const prisma = require('../lib/prisma')
const { emitTo } = require('../lib/socket')
const { verifyAuthorization, getValidAccessToken } = require('./tokenRefresh.service')
const { fetchVideosByIds } = require('./youtube.service')
const { extractImageIds, deleteImagesIfUnreferenced } = require('./storageStats.service')
const { isCachedUrl } = require('./socialImageCache.service')
const { sendYouTubeDataNoticeEmail } = require('./email.service')

// ─── Retención de los datos de YouTube ──────────────────────────────────────
//
// Lo que exigen las YouTube API Services Developer Policies (III.D y III.E.4):
//   - Estadísticas (suscriptores, vistas, likes…) se pueden guardar mientras la
//     autorización siga vigente, chequeándola cada 30 días como máximo.
//   - El resto (títulos, miniaturas) se refresca o se borra cada 30 días.
//   - Si el usuario desconecta desde la app → borrar dentro de 7 días.
//   - Si revoca desde Google o la autorización deja de funcionar → 30 días.
//
// Cómo lo cumplimos sin perder datos por accidente (decisión de Gastón, 2026-12):
//   - Desconectar a mano NO borra en el momento: programa el borrado (6 días, así
//     el cron diario lo hace antes del día 7). Reconectar con la misma cuenta de
//     Google antes de esa fecha lo cancela y no se pierde nada.
//   - Conexión caída: antes de programar nada se vuelve a probar contra Google (un
//     error de red no cuenta). Si de verdad está revocada, hay 28 días, con aviso a
//     los admins por campana y mail al detectarlo, a los 14 días y 5 días antes.
//     Antes de borrar se prueba otra vez: si volvió, no se borra.
//   - Al borrar, los informes NO se borran: se les quita solo la sección YouTube.
//     El análisis de IA ya escrito queda como está.
//
// Qué se borra: YouTubeSnapshot, YouTubeFollowerLog, la sección YouTube de los
// informes guardados (MonthlyReport.dataCache) y la caché del portal del cliente,
// y las miniaturas que se hubieran copiado a nuestro storage (las nuevas ya no se
// copian, ver youtubeSnapshot.service).

const DAY_MS = 24 * 60 * 60 * 1000
const DISCONNECT_GRACE_DAYS = 6    // < 7: el cron diario borra antes del día 7
const EXPIRED_GRACE_DAYS    = 28   // < 30, con el mismo margen
const REMINDER_AFTER_DAYS   = 14   // segundo aviso
const LAST_REMINDER_DAYS    = 5    // tercer aviso: "quedan 5 días"
const AUTH_CHECK_EVERY_HOURS = 20  // el cron es diario: < 24 para no saltear un día
const MAX_API_CALLS_PER_RUN = 3000 // tope de cuota de la Data API por corrida (1 unidad c/u)

function fmtDate(d) {
  return new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' })
}

function youtubeTabUrl(slug, projectId) {
  return `https://${slug}.${process.env.APP_DOMAIN || 'blisstracker.app'}/marketing?tab=rrss&sub=youtube&projectId=${projectId}`
}

function parseJson(raw, fallback) {
  if (!raw) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

// ─── Programar / cancelar ───────────────────────────────────────────────────

/** ¿Este proyecto tiene algo de YouTube guardado? */
async function hasYouTubeData(projectId) {
  const [snap, log, report] = await Promise.all([
    prisma.youTubeSnapshot.findFirst({ where: { projectId }, select: { id: true } }),
    prisma.youTubeFollowerLog.findFirst({ where: { projectId }, select: { id: true } }),
    prisma.monthlyReport.findFirst({ where: { projectId, dataCache: { contains: '"youtube":{' } }, select: { id: true } }),
  ])
  return !!(snap || log || report)
}

/**
 * Programa el borrado de los datos de YouTube de un proyecto. Si ya había uno
 * programado, queda la fecha más cercana (nunca se estira un plazo).
 * @returns {Promise<object|null>} el YouTubeDataPurge, o null si no había datos
 */
async function scheduleYouTubePurge({ projectId, workspaceId, reason, accountId = null, accountEmail = null }) {
  if (!(await hasYouTubeData(projectId))) return null
  const days = reason === 'disconnected' ? DISCONNECT_GRACE_DAYS : EXPIRED_GRACE_DAYS
  const purgeAfter = new Date(Date.now() + days * DAY_MS)
  const existing = await prisma.youTubeDataPurge.findUnique({ where: { projectId } })
  if (existing) {
    if (existing.purgeAfter <= purgeAfter) return existing
    return prisma.youTubeDataPurge.update({ where: { projectId }, data: { purgeAfter, reason, accountId, accountEmail } })
  }
  return prisma.youTubeDataPurge.create({ data: { projectId, workspaceId, reason, accountId, accountEmail, purgeAfter } })
}

/**
 * Al (re)conectar YouTube en un proyecto. Con la misma cuenta de Google (o si no
 * se sabía cuál era) cancela el borrado y no se pierde nada. Con OTRA cuenta es
 * otro canal: los datos del anterior se borran ya, para no mezclar los dos.
 * @returns {Promise<'none'|'cancelled'|'purged'>}
 */
async function onYouTubeConnected({ projectId, workspaceId, accountId }) {
  const purge = await prisma.youTubeDataPurge.findUnique({ where: { projectId } })
  if (!purge) return 'none'
  if (!purge.accountId || !accountId || purge.accountId === accountId) {
    await prisma.youTubeDataPurge.deleteMany({ where: { projectId } })
    return 'cancelled'
  }
  const imageIds = await purgeYouTubeData({ projectId, workspaceId })
  await deleteImagesIfUnreferenced(imageIds)
  return 'purged'
}

// ─── Borrar ─────────────────────────────────────────────────────────────────

/**
 * Borra los datos de YouTube de un proyecto (no la integración). Devuelve los ids
 * de imágenes copiadas que quedaron sin referencia: el llamador los pasa a
 * deleteImagesIfUnreferenced (una vez por corrida, porque recorre todo).
 */
async function purgeYouTubeData({ projectId, workspaceId }) {
  const [snaps, reports] = await Promise.all([
    prisma.youTubeSnapshot.findMany({ where: { projectId }, select: { topVideos: true } }),
    prisma.monthlyReport.findMany({ where: { projectId, dataCache: { contains: '"youtube":{' } }, select: { id: true, dataCache: true } }),
  ])
  const imageIds = snaps.flatMap(s => extractImageIds(s.topVideos))

  const reportUpdates = []
  for (const r of reports) {
    const dc = parseJson(r.dataCache, null)
    if (!dc?.sections?.youtube) continue
    imageIds.push(...extractImageIds(JSON.stringify(dc.sections.youtube)))
    dc.sections.youtube = null
    reportUpdates.push({ id: r.id, dataCache: JSON.stringify(dc) })
  }

  await prisma.$transaction([
    prisma.youTubeSnapshot.deleteMany({ where: { projectId } }),
    prisma.youTubeFollowerLog.deleteMany({ where: { projectId } }),
    ...reportUpdates.map(u => prisma.monthlyReport.update({ where: { id: u.id }, data: { dataCache: u.dataCache } })),
    // El portal guarda una copia del informe en vivo: se recalcula en la próxima visita.
    prisma.projectClientPortal.updateMany({ where: { projectId }, data: { liveDataCache: null, liveDataCachedAt: null } }),
    prisma.youTubeDataPurge.deleteMany({ where: { projectId } }),
  ])
  console.log(`[YouTubeRetention] Datos de YouTube borrados: proyecto ${projectId} (workspace ${workspaceId}), ${snaps.length} snapshots, ${reportUpdates.length} informes.`)
  return imageIds
}

// ─── Avisos ─────────────────────────────────────────────────────────────────

function noticeMessage(purge, projectName, step) {
  const date = fmtDate(purge.purgeAfter)
  const daysLeft = Math.max(1, Math.ceil((new Date(purge.purgeAfter).getTime() - Date.now()) / DAY_MS))
  const prefix = step >= 2 ? `Quedan ${daysLeft} días. ` : ''
  if (purge.reason === 'orphan') {
    return `${prefix}${projectName} tiene métricas de YouTube guardadas pero ningún canal conectado. Si no conectás el canal antes del ${date}, se borran (también la sección YouTube de los informes).`
  }
  return `${prefix}La conexión de YouTube de ${projectName} se cayó: Google ya no nos deja leer el canal. Reconectala antes del ${date} o se borran sus métricas guardadas de YouTube (también la sección YouTube de los informes).`
}

async function notifyAdmins(purge, step) {
  const project = await prisma.project.findUnique({
    where: { id: purge.projectId },
    select: { name: true, workspace: { select: { name: true, slug: true } } },
  })
  if (!project) return
  const admins = await prisma.workspaceMember.findMany({
    where:  { workspaceId: purge.workspaceId, active: true, role: { in: ['admin', 'owner'] } },
    select: { userId: true, user: { select: { email: true } } },
  })
  if (!admins.length) return
  const message = noticeMessage(purge, project.name, step)
  await prisma.notification.createMany({
    data: admins.map(a => ({ userId: a.userId, workspaceId: purge.workspaceId, projectId: purge.projectId, type: 'YOUTUBE_DATA', message })),
  })
  for (const a of admins) emitTo(`user:${a.userId}`, 'notification:new', { type: 'YOUTUBE_DATA' })
  const emails = [...new Set(admins.map(a => a.user?.email).filter(Boolean))]
  await sendYouTubeDataNoticeEmail(emails, {
    workspaceName: project.workspace.name, projectName: project.name, message,
    appUrl: youtubeTabUrl(project.workspace.slug, purge.projectId),
  }, purge.workspaceId)
}

// ─── Cron diario ────────────────────────────────────────────────────────────

/**
 * 1. Integraciones de YouTube caídas sin borrado programado: se prueban contra
 *    Google; si siguen revocadas, se programa el borrado (28 días) y se avisa.
 *    Antes, las activas sin chequeo en el último día se verifican: así una revocación
 *    hecha desde Google se detecta en ≤ 1 día y el borrado (a 28 días) queda dentro
 *    de los 30 días DESDE LA REVOCACIÓN que pide la política. Es solo un refresco de
 *    token: no gasta cuota de la Data API.
 * 2. Proyectos con datos de YouTube y sin integración (desconectados antes de que
 *    existiera esto): borrado en 28 días, con aviso.
 * 3. Segundo y tercer aviso.
 * 4. Borrados vencidos: antes de borrar se confirma que la autorización sigue sin
 *    volver (si volvió, se cancela).
 */
async function runYouTubeRetention() {
  const now = new Date()
  const stats = { scheduled: 0, cancelled: 0, purged: 0, reminders: 0 }

  // 0. Chequeo diario de las activas (detecta revocaciones hechas desde Google)
  const staleCheck = new Date(now.getTime() - AUTH_CHECK_EVERY_HOURS * 60 * 60 * 1000)
  const toCheck = await prisma.projectIntegration.findMany({
    where: { type: 'google_youtube', status: 'active', OR: [{ lastAuthCheckAt: null }, { lastAuthCheckAt: { lt: staleCheck } }] },
  })
  for (const intg of toCheck) await verifyAuthorization(intg) // si está revocada la deja `expired` → paso 1

  // 1. Caídas
  const expired = await prisma.projectIntegration.findMany({
    where: { type: 'google_youtube', status: { not: 'active' }, project: { youtubeDataPurge: { is: null } } },
  })
  for (const intg of expired) {
    const check = await verifyAuthorization(intg)
    if (check !== 'revoked') continue // volvió, o no se pudo saber: se reintenta mañana
    const purge = await scheduleYouTubePurge({ projectId: intg.projectId, workspaceId: intg.workspaceId, reason: 'expired', accountId: intg.accountId, accountEmail: intg.accountEmail })
    if (purge && purge.remindersSent === 0) {
      await notifyAdmins(purge, 0).catch(err => console.error('[YouTubeRetention] Aviso falló:', err.message))
      await prisma.youTubeDataPurge.update({ where: { id: purge.id }, data: { remindersSent: 1 } })
      stats.scheduled++
    }
  }

  // 2. Datos sin integración
  const withData = await prisma.youTubeSnapshot.findMany({ distinct: ['projectId'], select: { projectId: true, workspaceId: true } })
  for (const { projectId, workspaceId } of withData) {
    const [intg, purge] = await Promise.all([
      prisma.projectIntegration.findUnique({ where: { projectId_type: { projectId, type: 'google_youtube' } }, select: { id: true } }),
      prisma.youTubeDataPurge.findUnique({ where: { projectId }, select: { id: true } }),
    ])
    if (intg || purge) continue
    const created = await scheduleYouTubePurge({ projectId, workspaceId, reason: 'orphan' })
    if (created) {
      await notifyAdmins(created, 0).catch(err => console.error('[YouTubeRetention] Aviso falló:', err.message))
      await prisma.youTubeDataPurge.update({ where: { id: created.id }, data: { remindersSent: 1 } })
      stats.scheduled++
    }
  }

  // 3. Recordatorios (solo de lo que no decidió nadie: caídas y huérfanos)
  const pending = await prisma.youTubeDataPurge.findMany({ where: { reason: { in: ['expired', 'orphan'] }, purgeAfter: { gt: now } } })
  for (const p of pending) {
    const second = p.remindersSent === 1 && now - p.createdAt >= REMINDER_AFTER_DAYS * DAY_MS
    const last   = p.remindersSent === 2 && p.purgeAfter - now <= LAST_REMINDER_DAYS * DAY_MS
    if (!second && !last) continue
    await notifyAdmins(p, p.remindersSent).catch(err => console.error('[YouTubeRetention] Aviso falló:', err.message))
    await prisma.youTubeDataPurge.update({ where: { id: p.id }, data: { remindersSent: p.remindersSent + 1 } })
    stats.reminders++
  }

  // 4. Vencidos
  const due = await prisma.youTubeDataPurge.findMany({ where: { purgeAfter: { lte: now } } })
  const imageIds = []
  for (const p of due) {
    const intg = await prisma.projectIntegration.findUnique({ where: { projectId_type: { projectId: p.projectId, type: 'google_youtube' } } })
    if (intg) {
      const sameAccount = !p.accountId || !intg.accountId || p.accountId === intg.accountId
      // Reconectó con la misma cuenta y no pasó por el callback (p. ej. propagación
      // del token desde otro proyecto): si la autorización anda, no se borra.
      if (sameAccount && (intg.status === 'active' || (await verifyAuthorization(intg)) === 'ok')) {
        await prisma.youTubeDataPurge.delete({ where: { id: p.id } })
        stats.cancelled++
        continue
      }
    }
    imageIds.push(...await purgeYouTubeData({ projectId: p.projectId, workspaceId: p.workspaceId }))
    // Una integración caída con los datos ya borrados no sirve para nada: se suelta
    // (y se revoca en Google si era el último uso de esa cuenta).
    if (intg && p.reason === 'expired' && intg.status !== 'active') {
      const { releaseGoogleConnections } = require('./googleRevoke.service')
      await releaseGoogleConnections({ integrationIds: [intg.id] }).catch(err => console.error('[YouTubeRetention] No se pudo soltar la integración:', err.message))
    }
    stats.purged++
  }
  if (imageIds.length) await deleteImagesIfUnreferenced(imageIds)

  console.log(`[YouTubeRetention] Programados ${stats.scheduled}, recordatorios ${stats.reminders}, cancelados ${stats.cancelled}, borrados ${stats.purged}.`)
  return stats
}

// ─── Refresco (días 1 y 15) ─────────────────────────────────────────────────

/**
 * Para cada YouTube conectado: confirma la autorización contra Google (cumple el
 * "cada 30 días") y refresca título, miniatura y estadísticas de todos los videos
 * guardados, en snapshots y en la sección YouTube de los informes. Los videos que
 * ya no existen se quitan. Las miniaturas pasan a ser las de YouTube (las copias
 * viejas en nuestro storage se borran).
 */
async function refreshYouTubeData() {
  const integrations = await prisma.projectIntegration.findMany({ where: { type: 'google_youtube', status: 'active' } })
  let calls = 0
  const stats = { projects: 0, revoked: 0, videosUpdated: 0, videosRemoved: 0, skipped: 0 }
  const oldImageIds = []

  for (const intg of integrations) {
    if (calls >= MAX_API_CALLS_PER_RUN) { stats.skipped++; continue }
    const check = await verifyAuthorization(intg)
    if (check === 'revoked') { stats.revoked++; continue } // el cron diario programa el borrado
    if (check !== 'ok') continue

    const [snaps, reports] = await Promise.all([
      prisma.youTubeSnapshot.findMany({ where: { projectId: intg.projectId }, select: { id: true, topVideos: true } }),
      prisma.monthlyReport.findMany({ where: { projectId: intg.projectId, dataCache: { contains: '"youtube":{' } }, select: { id: true, dataCache: true } }),
    ])
    const snapVideos = snaps.map(s => ({ id: s.id, list: parseJson(s.topVideos, []) }))
    const reportData = reports.map(r => ({ id: r.id, dc: parseJson(r.dataCache, null) })).filter(r => r.dc?.sections?.youtube)
    const ids = new Set()
    for (const s of snapVideos) for (const v of s.list) if (v?.id) ids.add(v.id)
    for (const r of reportData) {
      for (const v of r.dc.sections.youtube.topVideos || []) if (v?.id) ids.add(v.id)
      if (r.dc.sections.youtube.bestVideo?.id) ids.add(r.dc.sections.youtube.bestVideo.id)
    }
    stats.projects++
    if (ids.size === 0) continue

    let found
    try {
      const token = await getValidAccessToken({ ...intg, ...(await prisma.projectIntegration.findUnique({ where: { id: intg.id }, select: { accessToken: true, expiresAt: true } })) })
      const res = await fetchVideosByIds(token, [...ids])
      found = res.found
      calls += res.calls
    } catch (err) {
      console.error(`[YouTubeRetention] No se pudieron refrescar los videos del proyecto ${intg.projectId}: ${err.response?.status || ''} ${err.message}`)
      continue
    }

    const refresh = (list) => list.flatMap(v => {
      if (!v?.id) return [v]
      const fresh = found.get(v.id)
      if (!fresh) { stats.videosRemoved++; if (isCachedUrl(v.coverUrl)) oldImageIds.push(...extractImageIds(v.coverUrl)); return [] }
      if (isCachedUrl(v.coverUrl)) oldImageIds.push(...extractImageIds(v.coverUrl))
      stats.videosUpdated++
      return [{ ...v, title: fresh.title ?? v.title, coverUrl: fresh.coverUrl ?? null,
        viewCount: fresh.viewCount ?? v.viewCount, likeCount: fresh.likeCount ?? v.likeCount, commentCount: fresh.commentCount ?? v.commentCount }]
    })

    const ops = snapVideos.map(s => prisma.youTubeSnapshot.update({ where: { id: s.id }, data: { topVideos: JSON.stringify(refresh(s.list)) } }))
    for (const r of reportData) {
      const yt = r.dc.sections.youtube
      yt.topVideos = refresh(yt.topVideos || [])
      yt.bestVideo = yt.bestVideo?.id ? (yt.topVideos.find(v => v.id === yt.bestVideo.id) || yt.topVideos[0] || null) : yt.bestVideo
      ops.push(prisma.monthlyReport.update({ where: { id: r.id }, data: { dataCache: JSON.stringify(r.dc) } }))
    }
    ops.push(prisma.projectClientPortal.updateMany({ where: { projectId: intg.projectId }, data: { liveDataCache: null, liveDataCachedAt: null } }))
    await prisma.$transaction(ops)
  }

  if (oldImageIds.length) await deleteImagesIfUnreferenced(oldImageIds)
  console.log(`[YouTubeRetention] Refresco: ${stats.projects} proyectos, ${stats.videosUpdated} videos actualizados, ${stats.videosRemoved} quitados (ya no existen), ${stats.revoked} autorizaciones caídas, ${stats.skipped} salteados por tope de cuota, ${calls} unidades de la Data API.`)
  return { ...stats, calls }
}

module.exports = {
  scheduleYouTubePurge,
  onYouTubeConnected,
  purgeYouTubeData,
  runYouTubeRetention,
  refreshYouTubeData,
  hasYouTubeData,
  DISCONNECT_GRACE_DAYS,
  EXPIRED_GRACE_DAYS,
}
