/**
 * Limpieza anual de Contenido.
 *
 * Cada enero se avisa a los admins/owner de cada workspace que el 1° de febrero se
 * borran los archivos subidos desde Contenido de las piezas de años anteriores.
 * Durante enero pueden bajarlos en ZIP y, si quieren, borrarlos antes ("Borrar
 * ahora", por proyecto). Lo que quede se borra solo el 1° de febrero.
 *
 * QUÉ SE BORRA — un archivo subido a una pieza existe dos veces en R2:
 *   - el `ContentAsset` de la pieza, y
 *   - su copia en la Nube (`ProjectFile` con `fromContent`, en "<Mes>/<Pieza>/"),
 *     que hace services/contentFileMirror.service.js.
 * Se borran los dos. Lo subido DIRECTO a la Nube no se toca nunca, aunque esté
 * vinculado a una pieza (no tiene `fromContent`). Los assets tipo "link" (URL
 * externa, sin archivo) tampoco: no ocupan nada. La pieza no se borra: queda con
 * su texto, estado, comentarios e historial, y `assetsPurgedAt` marcado.
 *
 * QUÉ ES "DE AÑOS ANTERIORES" — se mira la pieza, no el archivo: su fecha de
 * publicación (`scheduledDate`) anterior al 1° de enero del año de la limpieza; si
 * la pieza no tiene fecha, la fecha de subida del archivo. Una copia de la Nube
 * cuya pieza ya se borró usa su propia fecha de subida.
 *
 * INVARIANTE: sin aviso no se borra nada. La fila `ContentRetentionRun` se crea al
 * mandar el primer aviso, y `purgeAfter` es el 1° de febrero o, si el aviso salió
 * tarde (el workspace apareció a fin de enero, el server estuvo caído), 7 días
 * después del aviso.
 */
const prisma = require('../lib/prisma')
const { deleteUnreferencedObjects } = require('../lib/sharedObjects')
const { emitTo } = require('../lib/socket')
const { sendContentRetentionNoticeEmail } = require('./email.service')
const { sanitizeName } = require('../controllers/projects/projectFiles.controller')
const { monthLabel } = require('../lib/monthUtils')
const { workspaceUrl } = require('../lib/publicUrls')
const { DEFAULT_TZ, dateStringInTz } = require('../utils/dates')

const DAY_MS = 24 * 60 * 60 * 1000
const MIN_NOTICE_DAYS = 7
const REMINDER_DAYS_BEFORE = 7
// Una parte del ZIP: se baja como descarga nativa del navegador (va directo a
// disco), pero sigue siendo una sola respuesta HTTP armada al vuelo. 1 GB es lo
// que entra holgado en el tiempo de una conexión normal.
const PART_MAX_BYTES = 1024 * 1024 * 1024
const PART_MAX_FILES = 1000
// Un workspace suspendido o cancelado no recibe aviso (no puede entrar a bajar).
const NOTICE_STATUSES = ['trialing', 'active', 'past_due']
const DOWNLOAD_PURPOSE = 'content-retention-zip'

const DEFAULT_NAME_BY_MIME = {
  'image/png': 'imagen.png', 'image/jpeg': 'imagen.jpg', 'image/webp': 'imagen.webp', 'image/gif': 'imagen.gif',
  'video/mp4': 'video.mp4', 'video/quicktime': 'video.mov', 'video/webm': 'video.webm',
}

// ─── Fechas ───────────────────────────────────────────────────────────────────
// Argentina no tiene horario de verano desde 2009: medianoche de Buenos Aires es
// 03:00 UTC. Unas horas de diferencia para un workspace en otra zona horaria no
// cambian nada en una limpieza anual.
function artMidnight(ymd) { return new Date(`${ymd}T03:00:00.000Z`) }

/** Año de la limpieza en curso según la fecha (en Buenos Aires). */
function todayParts(now) {
  const ymd = dateStringInTz(now, DEFAULT_TZ)
  return { ymd, year: Number(ymd.slice(0, 4)), month: Number(ymd.slice(5, 7)) }
}

function fmtDate(d) {
  return new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: DEFAULT_TZ })
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

// ─── Qué se borra ─────────────────────────────────────────────────────────────

/**
 * Filtros de "pieza de años anteriores" para la limpieza del año `year`.
 * `scheduledDate` es un string "YYYY-MM-DD", así que se compara como texto; el
 * `gte` deja afuera un string vacío, que también sería "menor".
 */
function cutoffFilters(year) {
  const cutoffYmd = `${year}-01-01`
  const cutoffDate = artMidnight(cutoffYmd)
  const dated = { scheduledDate: { gte: '1000-01-01', lt: cutoffYmd } }
  const undated = { OR: [{ scheduledDate: null }, { scheduledDate: '' }] }
  return { cutoffDate, dated, undated }
}

/**
 * Archivos a borrar en la limpieza del año `year`: assets de piezas y copias de la
 * Nube. Con `projectId`, solo los de ese proyecto. Incluye los de la papelera.
 */
async function collectCandidates(workspaceId, year, { projectId } = {}) {
  const { cutoffDate, dated, undated } = cutoffFilters(year)
  const [assets, files] = await Promise.all([
    prisma.contentAsset.findMany({
      where: {
        workspaceId,
        kind: { not: 'link' },
        AND: [
          projectId ? { piece: { projectId } } : {},
          { OR: [{ piece: dated }, { piece: undated, createdAt: { lt: cutoffDate } }] },
        ],
      },
      select: {
        id: true, pieceId: true, objectKey: true, posterKey: true, sizeBytes: true, mimeType: true,
        fileName: true, createdAt: true,
        piece: { select: { projectId: true, title: true, scheduledDate: true } },
      },
    }),
    prisma.projectFile.findMany({
      where: {
        workspaceId,
        fromContent: true,
        type: 'file',
        ...(projectId ? { projectId } : {}),
        OR: [
          { sourcePiece: { is: dated } },
          { sourcePiece: { is: undated }, createdAt: { lt: cutoffDate } },
          { sourcePieceId: null, createdAt: { lt: cutoffDate } },
        ],
      },
      select: {
        id: true, projectId: true, parentId: true, objectKey: true, posterKey: true, sizeBytes: true,
        mimeType: true, name: true, createdAt: true, sourcePieceId: true, contentAssetId: true,
        sourcePiece: { select: { title: true, scheduledDate: true } },
      },
    }),
  ])
  return { assets, files }
}

function monthOf(scheduledDate, createdAt) {
  if (typeof scheduledDate === 'string' && /^\d{4}-\d{2}/.test(scheduledDate)) return scheduledDate.slice(0, 7)
  return dateStringInTz(createdAt, DEFAULT_TZ).slice(0, 7)
}

/** Agrupa los candidatos por proyecto: { projectId → { assets, files, bytes, count, pieceIds } }. */
function groupByProject({ assets, files }) {
  const groups = new Map()
  const get = id => {
    if (!groups.has(id)) groups.set(id, { projectId: id, assets: [], files: [], bytes: 0, count: 0, pieceIds: new Set() })
    return groups.get(id)
  }
  for (const a of assets) {
    const g = get(a.piece.projectId)
    g.assets.push(a); g.bytes += a.sizeBytes || 0; g.count += 1; g.pieceIds.add(a.pieceId)
  }
  for (const f of files) {
    const g = get(f.projectId)
    g.files.push(f)
    // Una copia que comparte el objeto con el asset de la pieza es el mismo
    // archivo: no suma tamaño ni cantidad (lib/sharedObjects.js). Las copias
    // viejas, duplicadas en R2, sí.
    if (!f.contentAssetId) { g.bytes += f.sizeBytes || 0; g.count += 1 }
    if (f.sourcePieceId) g.pieceIds.add(f.sourcePieceId)
  }
  return groups
}

/**
 * Lo que va al ZIP de un proyecto, en orden cronológico y partido en partes de
 * hasta 1 GB / 1000 archivos. Van los archivos de las piezas; de las copias de la
 * Nube solo las que no tienen ya su original en el ZIP (la pieza les borró el
 * asset): son el mismo archivo, bajarlo dos veces no sirve. Determinístico, así el
 * link de descarga vuelve a armar exactamente la misma parte.
 */
function buildParts(group) {
  const covered = new Map()
  const sig = (pieceId, size, mime) => `${pieceId}|${size}|${mime}`
  const items = group.assets.map(a => {
    const k = sig(a.pieceId, a.sizeBytes, a.mimeType)
    covered.set(k, (covered.get(k) || 0) + 1)
    return {
      kind: 'asset', id: a.id, objectKey: a.objectKey, sizeBytes: a.sizeBytes || 0,
      month: monthOf(a.piece.scheduledDate, a.createdAt),
      pieceTitle: a.piece.title, name: a.fileName || DEFAULT_NAME_BY_MIME[a.mimeType] || 'archivo',
    }
  })
  const assetIds = new Set(group.assets.map(a => a.id))
  for (const f of group.files) {
    if (f.contentAssetId && assetIds.has(f.contentAssetId)) continue // mismo objeto que el asset
    const k = f.sourcePieceId ? sig(f.sourcePieceId, f.sizeBytes, f.mimeType) : null
    if (k && covered.get(k) > 0) { covered.set(k, covered.get(k) - 1); continue }
    items.push({
      kind: 'file', id: f.id, objectKey: f.objectKey, sizeBytes: f.sizeBytes || 0,
      month: monthOf(f.sourcePiece?.scheduledDate, f.createdAt),
      pieceTitle: f.sourcePiece?.title || 'Sin pieza', name: f.name || 'archivo',
    })
  }
  items.sort((a, b) =>
    a.month.localeCompare(b.month) || a.pieceTitle.localeCompare(b.pieceTitle) ||
    a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind) || a.id - b.id)

  const parts = []
  let cur = null
  for (const it of items) {
    if (!cur || (cur.items.length && (cur.bytes + it.sizeBytes > PART_MAX_BYTES || cur.items.length >= PART_MAX_FILES))) {
      cur = { part: parts.length + 1, items: [], bytes: 0 }
      parts.push(cur)
    }
    cur.items.push(it); cur.bytes += it.sizeBytes
  }
  for (const p of parts) {
    const first = p.items[0].month, last = p.items[p.items.length - 1].month
    p.label = first === last ? monthLabel(first) : `${monthLabel(first)} – ${monthLabel(last)}`
    p.files = p.items.length
  }
  return parts
}

/** Rutas dentro del ZIP: "<Mes>/<Pieza>/<archivo>", sin repetir. */
function zipPaths(items) {
  const used = new Set()
  return items.map(it => {
    const base = `${monthLabel(it.month)}/${sanitizeName(it.pieceTitle) || 'Sin título'}/${sanitizeName(it.name) || 'archivo'}`
    let path = base, i = 2
    while (used.has(path)) {
      const dot = base.lastIndexOf('.')
      path = dot > base.lastIndexOf('/') ? `${base.slice(0, dot)} (${i})${base.slice(dot)}` : `${base} (${i})`
      i++
    }
    used.add(path)
    return { ...it, zipPath: path }
  })
}

// ─── Borrado ──────────────────────────────────────────────────────────────────

/**
 * Carpetas que quedaron vacías por el borrado ("<Mes>/<Pieza>/" del espejo): se
 * borran subiendo por el árbol mientras sigan vacías. Solo se miran las carpetas
 * que contenían algo de lo borrado; una carpeta que el equipo dejó vacía a
 * propósito en otro lado no se toca.
 */
async function removeEmptyFolders(folderIds) {
  const queue = [...new Set(folderIds.filter(Boolean))]
  const seen = new Set()
  while (queue.length) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    const folder = await prisma.projectFile.findFirst({ where: { id, type: 'folder' }, select: { id: true, parentId: true } })
    if (!folder) continue
    if (await prisma.projectFile.count({ where: { parentId: id } })) continue
    await prisma.projectFile.delete({ where: { id } }).catch(() => {})
    if (folder.parentId) queue.push(folder.parentId)
  }
}

/**
 * Borra los archivos de un proyecto: primero la base (en una transacción), después
 * las carpetas que quedaron vacías y por último R2. Idempotente.
 * @returns {Promise<{ bytes: number, files: number }>}
 */
async function purgeProjectFiles({ workspaceId, projectId, year, now = new Date() }) {
  const group = groupByProject(await collectCandidates(workspaceId, year, { projectId })).get(projectId)
  if (!group) return { bytes: 0, files: 0 }

  const assetIds = group.assets.map(a => a.id)
  const fileIds = group.files.map(f => f.id)
  const assetPieceIds = [...new Set(group.assets.map(a => a.pieceId))]
  const keys = [
    ...group.assets.flatMap(a => [a.objectKey, a.posterKey]),
    ...group.files.flatMap(f => [f.objectKey, f.posterKey]),
  ].filter(Boolean)

  await prisma.$transaction([
    prisma.contentAsset.deleteMany({ where: { id: { in: assetIds }, workspaceId } }),
    prisma.projectFile.deleteMany({ where: { id: { in: fileIds }, workspaceId, fromContent: true } }),
    prisma.contentPiece.updateMany({ where: { id: { in: assetPieceIds }, workspaceId }, data: { assetsPurgedAt: now } }),
  ])
  await removeEmptyFolders(group.files.map(f => f.parentId))
    .catch(err => console.warn(`[ContentRetention] Carpetas vacías de ${projectId}:`, err.message))
  // Después de las filas, y solo lo que nadie más usa: el asset y su copia de la
  // Nube comparten el objeto (lib/sharedObjects.js).
  if (keys.length) await deleteUnreferencedObjects(keys)

  return { bytes: group.bytes, files: group.count }
}

/** Deja asentado en la limpieza que el proyecto se borró (a mano o automático). */
async function recordProjectPurge(run, projectId, result, actor = null, now = new Date()) {
  const data = {
    purgedAt: now,
    purgedById: actor?.id ?? null,
    purgedByName: actor?.name ?? null,
    purgedBytes: BigInt(result.bytes),
    purgedFiles: result.files,
  }
  await prisma.contentRetentionProject.upsert({
    where: { runId_projectId: { runId: run.id, projectId } },
    create: { runId: run.id, workspaceId: run.workspaceId, projectId, ...data },
    update: data,
  })
}

// ─── Lo que ve el admin ───────────────────────────────────────────────────────

/** La limpieza en curso (avisada y sin ejecutar) del workspace, si hay. */
function activeRun(workspaceId) {
  return prisma.contentRetentionRun.findFirst({
    where: { workspaceId, purgedAt: null },
    orderBy: { year: 'desc' },
  })
}

/**
 * Estado para Preferencias → Global y el aviso de /contenido. Sin limpieza en
 * curso devuelve `active: false` y, si hubo una en los últimos 30 días, su resumen.
 */
async function getStatus(workspaceId, { now = new Date() } = {}) {
  const run = await prisma.contentRetentionRun.findFirst({
    where: { workspaceId },
    orderBy: { year: 'desc' },
    include: { projects: { include: { project: { select: { name: true } } } } },
  })
  if (!run) return { active: false, last: null }

  const purgedBytesOf = rows => rows.reduce((s, r) => s + Number(r.purgedBytes || 0), 0)
  if (run.purgedAt) {
    const recent = now - new Date(run.purgedAt) < 30 * DAY_MS
    return {
      active: false,
      last: recent ? { year: run.year, dataYear: run.year - 1, purgedAt: run.purgedAt, purgedBytes: purgedBytesOf(run.projects) } : null,
    }
  }

  const groups = groupByProject(await collectCandidates(workspaceId, run.year))
  const projectIds = new Set([...groups.keys(), ...run.projects.map(p => p.projectId)])
  const names = new Map((await prisma.project.findMany({
    where: { id: { in: [...projectIds] }, workspaceId },
    select: { id: true, name: true, active: true },
  })).map(p => [p.id, p]))
  const records = new Map(run.projects.map(r => [r.projectId, r]))

  const projects = [...projectIds].map(id => {
    const g = groups.get(id)
    const rec = records.get(id)
    const downloads = Array.isArray(rec?.downloads) ? rec.downloads : []
    const downloadedParts = new Set(downloads.map(d => d.part))
    return {
      projectId: id,
      name: names.get(id)?.name || `Proyecto #${id}`,
      projectActive: names.get(id)?.active ?? false,
      bytes: g?.bytes || 0,
      files: g?.count || 0,
      pieces: g?.pieceIds.size || 0,
      parts: g ? buildParts(g).map(p => ({ part: p.part, label: p.label, files: p.files, bytes: p.bytes, downloaded: downloadedParts.has(p.part) })) : [],
      purgedAt: rec?.purgedAt ?? null,
      purgedByName: rec?.purgedByName ?? null,
      purgedBytes: Number(rec?.purgedBytes || 0),
    }
  })
    .filter(p => p.files > 0 || p.purgedAt)
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))

  const pending = projects.filter(p => p.files > 0)
  return {
    active: true,
    year: run.year,
    dataYear: run.year - 1,
    noticeSentAt: run.noticeSentAt,
    purgeAfter: run.purgeAfter,
    totals: {
      bytes: pending.reduce((s, p) => s + p.bytes, 0),
      files: pending.reduce((s, p) => s + p.files, 0),
      projects: pending.length,
      purgedBytes: purgedBytesOf(run.projects),
    },
    projects,
  }
}

// ─── Avisos ───────────────────────────────────────────────────────────────────

function noticeMessage(step, { dataYear, purgeAfter, bytes, files, now }) {
  const date = fmtDate(purgeAfter)
  const what = `los archivos subidos desde Contenido de las piezas de ${dataYear} y anteriores (${fmtBytes(bytes)} en ${files} archivo${files === 1 ? '' : 's'})`
  if (step === 'reminder') {
    const daysLeft = Math.max(1, Math.ceil((new Date(purgeAfter) - now) / DAY_MS))
    return `Quedan ${daysLeft} día${daysLeft === 1 ? '' : 's'}: el ${date} se borran ${what}. Descargalos antes desde Preferencias → Global. Lo subido directo a la Nube no se toca.`
  }
  if (step === 'done') {
    return `Se borraron ${fmtBytes(bytes)} de archivos de piezas de Contenido de ${dataYear} y anteriores. Las piezas, sus textos y sus comentarios siguen en Contenido.`
  }
  return `El ${date} se borran ${what}. Podés descargarlos o borrarlos antes desde Preferencias → Global. Lo subido directo a la Nube no se toca.`
}

async function notifyAdmins(workspace, run, step, { bytes, files, projects = [] }, now) {
  const admins = await prisma.workspaceMember.findMany({
    where: { workspaceId: workspace.id, active: true, role: { in: ['admin', 'owner'] } },
    select: { userId: true, user: { select: { email: true } } },
  })
  if (!admins.length) return
  const message = noticeMessage(step, { dataYear: run.year - 1, purgeAfter: run.purgeAfter, bytes, files, now })
  await prisma.notification.createMany({
    data: admins.map(a => ({ userId: a.userId, workspaceId: workspace.id, type: 'CONTENT_RETENTION', message })),
  })
  for (const a of admins) emitTo(`user:${a.userId}`, 'notification:new', { type: 'CONTENT_RETENTION' })
  if (step === 'done') return // el cierre va solo a la campana
  const emails = [...new Set(admins.map(a => a.user?.email).filter(Boolean))]
  await sendContentRetentionNoticeEmail(emails, {
    workspaceName: workspace.name,
    step,
    message,
    dataYear: run.year - 1,
    purgeDate: fmtDate(run.purgeAfter),
    totalSize: fmtBytes(bytes),
    projects: projects.slice(0, 10).map(p => ({ name: p.name, size: fmtBytes(p.bytes), files: p.files })),
    moreProjects: Math.max(0, projects.length - 10),
    appUrl: workspaceUrl(workspace.slug, '/preferences?tab=global#limpieza-contenido'),
  }, workspace.id)
}

async function projectSummaries(workspaceId, year) {
  const groups = groupByProject(await collectCandidates(workspaceId, year))
  const names = new Map((await prisma.project.findMany({
    where: { id: { in: [...groups.keys()] }, workspaceId }, select: { id: true, name: true },
  })).map(p => [p.id, p.name]))
  const projects = [...groups.values()]
    .map(g => ({ projectId: g.projectId, name: names.get(g.projectId) || `Proyecto #${g.projectId}`, bytes: g.bytes, files: g.count }))
    .sort((a, b) => b.bytes - a.bytes)
  return {
    projects,
    bytes: projects.reduce((s, p) => s + p.bytes, 0),
    files: projects.reduce((s, p) => s + p.files, 0),
  }
}

// ─── Cron diario ──────────────────────────────────────────────────────────────

/**
 * 1. En enero: aviso a cada workspace con archivos para borrar que todavía no lo
 *    recibió este año (crea la `ContentRetentionRun`).
 * 2. Recordatorio, 7 días antes del borrado (si el aviso salió hace más de 2 días).
 * 3. Borrado de lo que quedó, en cualquier mes (si el server estuvo caído el 1° de
 *    febrero, lo hace en la corrida siguiente).
 */
async function runContentRetention(now = new Date()) {
  const stats = { noticed: 0, reminded: 0, purged: 0, purgedBytes: 0 }
  const { year, month } = todayParts(now)

  // 1. Avisos
  if (month === 1) {
    const workspaces = await prisma.workspace.findMany({
      where: { status: { in: NOTICE_STATUSES }, contentRetentionRuns: { none: { year } } },
      select: { id: true, name: true, slug: true },
    })
    for (const ws of workspaces) {
      try {
        const summary = await projectSummaries(ws.id, year)
        if (!summary.files) continue
        const purgeAfter = new Date(Math.max(artMidnight(`${year}-02-01`).getTime(), now.getTime() + MIN_NOTICE_DAYS * DAY_MS))
        const run = await prisma.contentRetentionRun.create({ data: { workspaceId: ws.id, year, noticeSentAt: now, purgeAfter } })
        await notifyAdmins(ws, run, 'notice', summary, now)
        stats.noticed++
      } catch (err) {
        if (err.code === 'P2002') continue // otra corrida ya lo avisó
        console.error(`[ContentRetention] Aviso de ${ws.id}:`, err.message)
      }
    }
  }

  // 2. Recordatorios
  const toRemind = await prisma.contentRetentionRun.findMany({
    where: {
      purgedAt: null,
      reminderSentAt: null,
      purgeAfter: { gt: now, lte: new Date(now.getTime() + REMINDER_DAYS_BEFORE * DAY_MS) },
      noticeSentAt: { lte: new Date(now.getTime() - 2 * DAY_MS) },
    },
    include: { workspace: { select: { id: true, name: true, slug: true } } },
  })
  for (const run of toRemind) {
    try {
      const summary = await projectSummaries(run.workspaceId, run.year)
      await prisma.contentRetentionRun.update({ where: { id: run.id }, data: { reminderSentAt: now } })
      if (summary.files) {
        await notifyAdmins(run.workspace, run, 'reminder', summary, now)
        stats.reminded++
      }
    } catch (err) { console.error(`[ContentRetention] Recordatorio de ${run.workspaceId}:`, err.message) }
  }

  // 3. Borrados vencidos
  const due = await prisma.contentRetentionRun.findMany({
    where: { purgedAt: null, purgeAfter: { lte: now } },
    include: { workspace: { select: { id: true, name: true, slug: true } } },
  })
  for (const run of due) {
    try {
      const groups = groupByProject(await collectCandidates(run.workspaceId, run.year))
      let bytes = 0, files = 0
      for (const projectId of groups.keys()) {
        const result = await purgeProjectFiles({ workspaceId: run.workspaceId, projectId, year: run.year, now })
        if (result.files) await recordProjectPurge(run, projectId, result, null, now)
        bytes += result.bytes; files += result.files
      }
      await prisma.contentRetentionRun.update({ where: { id: run.id }, data: { purgedAt: now } })
      if (files) await notifyAdmins(run.workspace, run, 'done', { bytes, files }, now)
      stats.purged++; stats.purgedBytes += bytes
      console.log(`[ContentRetention] Workspace ${run.workspaceId}: ${files} archivos borrados (${fmtBytes(bytes)}).`)
    } catch (err) { console.error(`[ContentRetention] Borrado de ${run.workspaceId}:`, err.message) }
  }

  return stats
}

module.exports = {
  runContentRetention,
  getStatus,
  activeRun,
  collectCandidates,
  groupByProject,
  buildParts,
  zipPaths,
  purgeProjectFiles,
  recordProjectPurge,
  noticeMessage,
  fmtBytes,
  DOWNLOAD_PURPOSE,
  PART_MAX_BYTES,
  PART_MAX_FILES,
}
