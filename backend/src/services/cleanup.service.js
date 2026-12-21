/**
 * Limpieza semanal de tablas de crecimiento ilimitado.
 *
 * Lee los umbrales desde PlatformSetting (gestionado desde SuperAdmin →
 * Configuración). Se ejecuta automáticamente cada domingo a las 03:00 ART,
 * y también puede dispararse manualmente desde el panel SuperAdmin cuando
 * se baja un retention setting y se quiere aplicar de inmediato.
 */
const prisma = require('../lib/prisma')
const { getSettings, getSetting } = require('../lib/platformSettings')
const { findOrphanImageIds, cleanupOrphanImages } = require('./storageStats.service')
const objectStorage = require('./objectStorage.service')
const { deleteUnreferencedObjects } = require('../lib/sharedObjects')

// Misma regla que ownedThumbKey en projectFiles.controller.js: solo se borra
// una miniatura que vive bajo files/<workspaceId>/thumbs/. Un posterKey que
// apunte al objectKey de otro archivo no se toca.
function ownedThumbKey(posterKey, workspaceId) {
  if (!posterKey || workspaceId == null) return null
  const prefix = `files/${workspaceId}/thumbs/`
  return posterKey.startsWith(prefix) ? posterKey : null
}

const RETENTION_KEYS = [
  'notificationReadRetentionDays',
  'notificationUnreadRetentionDays',
  'aiTokenLogsRetentionDays',
  'loginHistoryRetentionDays',
  'dailyInsightRetentionDays',
  'emailLogRetentionDays',
  'socialImageOrphanRetentionDays',
  'serpSnapshotRetentionDays',
  'followerLogRetentionDays',
  'conversionEventRetentionDays',
  'accessLogRetentionDays',
  'mcpAuthFailureRetentionDays',
]

// Los 6 logs DIARIOS de seguidores comparten un solo retention (followerLogRetentionDays).
const FOLLOWER_LOG_MODELS = [
  'instagramFollowerLog',
  'tikTokFollowerLog',
  'linkedinFollowerLog',
  'facebookFollowerLog',
  'youTubeFollowerLog',
  'competitorFollowerLog',
]

function daysAgo(d) {
  return new Date(Date.now() - d * 24 * 60 * 60 * 1000)
}

// El retention de ProjectAccessLog aplica SOLO a los reveals (quién vio una
// contraseña), que son los que crecen sin techo. Los eventos de cambio
// (alta/edición/baja de un acceso) son el historial que se muestra en la ficha
// del proyecto: son pocos y la pregunta que responden ("¿cuándo cambió esta
// contraseña?") no vence con el tiempo.
function revealLogsOlderThan(s) {
  return { action: 'reveal', createdAt: { lt: daysAgo(s.accessLogRetentionDays) } }
}

function hoursAgo(h) {
  return new Date(Date.now() - h * 60 * 60 * 1000)
}

/**
 * Cuenta cuántas filas se borrarían con los retention actuales (preview).
 * @param {string[]} tables — subset de ['notifications', 'aiTokenLog', 'userLogin',
 *   'dailyInsight', 'emailLog', 'socialImages', 'serpSnapshots', 'followerLogs',
 *   'conversionEvents', 'accessLogs', 'mcpAuthFailures', 'contentAssetsPending', 'contentPiecesTrash',
 *   'projectFilesPending', 'projectFilesTrash', 'chatAttachments']
 */
async function previewWeeklyCleanup(tables = null) {
  const s = await getSettings(RETENTION_KEYS)
  const result = {}

  if (!tables || tables.includes('notifications')) {
    result.notifications = await prisma.notification.count({
      where: {
        OR: [
          { read: true,  createdAt: { lt: daysAgo(s.notificationReadRetentionDays)   } },
          { read: false, createdAt: { lt: daysAgo(s.notificationUnreadRetentionDays) } },
        ],
      },
    })
  }
  if (!tables || tables.includes('aiTokenLog')) {
    result.aiTokenLog = await prisma.aiTokenLog.count({
      where: { createdAt: { lt: daysAgo(s.aiTokenLogsRetentionDays) } },
    })
  }
  if (!tables || tables.includes('userLogin')) {
    result.userLogin = await prisma.userLogin.count({
      where: { loginAt: { lt: daysAgo(s.loginHistoryRetentionDays) } },
    })
  }
  if (!tables || tables.includes('dailyInsight')) {
    result.dailyInsight = await prisma.dailyInsight.count({
      where: { createdAt: { lt: daysAgo(s.dailyInsightRetentionDays) } },
    })
  }
  if (!tables || tables.includes('emailLog')) {
    result.emailLog = await prisma.emailLog.count({
      where: { createdAt: { lt: daysAgo(s.emailLogRetentionDays) } },
    })
  }
  if (!tables || tables.includes('socialImages')) {
    const ids = await findOrphanImageIds({ olderThanDays: s.socialImageOrphanRetentionDays })
    result.socialImages = ids.length
  }
  if ((!tables || tables.includes('serpSnapshots')) && s.serpSnapshotRetentionDays > 0) {
    result.serpSnapshots = await prisma.serpSnapshot.count({
      where: { capturedAt: { lt: daysAgo(s.serpSnapshotRetentionDays) } },
    })
  }
  if ((!tables || tables.includes('followerLogs')) && s.followerLogRetentionDays > 0) {
    const cutoff = daysAgo(s.followerLogRetentionDays)
    const counts = await Promise.all(
      FOLLOWER_LOG_MODELS.map(m => prisma[m].count({ where: { createdAt: { lt: cutoff } } }))
    )
    result.followerLogs = counts.reduce((a, b) => a + b, 0)
  }
  if ((!tables || tables.includes('conversionEvents')) && s.conversionEventRetentionDays > 0) {
    result.conversionEvents = await prisma.conversionEvent.count({
      where: { createdAt: { lt: daysAgo(s.conversionEventRetentionDays) } },
    })
  }
  if ((!tables || tables.includes('accessLogs')) && s.accessLogRetentionDays > 0) {
    result.accessLogs = await prisma.projectAccessLog.count({ where: revealLogsOlderThan(s) })
  }
  // Se corta por lastAt y no por firstAt: mientras el conector roto siga insistiendo, la
  // fila sigue siendo el estado actual de un problema sin resolver, por vieja que sea.
  if ((!tables || tables.includes('mcpAuthFailures')) && s.mcpAuthFailureRetentionDays > 0) {
    result.mcpAuthFailures = await prisma.mcpAuthFailure.count({
      where: { lastAt: { lt: daysAgo(s.mcpAuthFailureRetentionDays) } },
    })
  }
  if (!tables || tables.includes('contentAssetsPending')) {
    // Retention en HORAS (no días, no entra en RETENTION_KEYS) — un upload
    // abandonado se detecta rápido, no en semanas. Ver contentAssetPendingRetentionHours.
    const hours = await getSetting('contentAssetPendingRetentionHours')
    result.contentAssetsPending = await prisma.contentAsset.count({
      where: { status: 'pending', createdAt: { lt: hoursAgo(hours) } },
    })
  }
  if (!tables || tables.includes('contentPiecesTrash')) {
    // Filtra por deletedAt (no createdAt) — no entra en RETENTION_KEYS. Ver
    // contentPieceTrashRetentionDays.
    const days = await getSetting('contentPieceTrashRetentionDays')
    result.contentPiecesTrash = await prisma.contentPiece.count({
      where: { deletedAt: { lt: daysAgo(days) } },
    })
  }
  if (!tables || tables.includes('projectFilesPending')) {
    // Retention en HORAS, mismo criterio que contentAssetsPending — ver
    // projectFilesPendingRetentionHours.
    const hours = await getSetting('projectFilesPendingRetentionHours')
    result.projectFilesPending = await prisma.projectFile.count({
      where: { type: 'file', status: 'pending', createdAt: { lt: hoursAgo(hours) } },
    })
  }
  if (!tables || tables.includes('projectFilesTrash')) {
    // Filtra por deletedAt (no createdAt) — no entra en RETENTION_KEYS. Ver
    // projectFileTrashRetentionDays.
    const days = await getSetting('projectFileTrashRetentionDays')
    result.projectFilesTrash = await prisma.projectFile.count({
      where: { deletedAt: { lt: daysAgo(days) } },
    })
  }
  if (!tables || tables.includes('chatAttachments')) {
    // Filtra por createdAt del adjunto (no del mensaje) — no entra en
    // RETENTION_KEYS porque, a diferencia de esas, hay que limpiar R2 antes de
    // borrar la fila. Ver chatAttachmentRetentionDays.
    const days = await getSetting('chatAttachmentRetentionDays')
    result.chatAttachments = await prisma.chatAttachment.count({
      where: { createdAt: { lt: daysAgo(days) } },
    })
  }
  return result
}

/**
 * Ejecuta la limpieza con los retention settings actuales.
 * @param {string[]} tables — subset opcional (por defecto todas)
 * @returns {Promise<Record<string, number>>} — filas eliminadas por tabla
 */
async function runWeeklyCleanup(tables = null) {
  const s = await getSettings(RETENTION_KEYS)
  const result = {}

  if (!tables || tables.includes('notifications')) {
    const { count } = await prisma.notification.deleteMany({
      where: {
        OR: [
          { read: true,  createdAt: { lt: daysAgo(s.notificationReadRetentionDays)   } },
          { read: false, createdAt: { lt: daysAgo(s.notificationUnreadRetentionDays) } },
        ],
      },
    })
    result.notifications = count
  }
  if (!tables || tables.includes('aiTokenLog')) {
    const { count } = await prisma.aiTokenLog.deleteMany({
      where: { createdAt: { lt: daysAgo(s.aiTokenLogsRetentionDays) } },
    })
    result.aiTokenLog = count
  }
  if (!tables || tables.includes('userLogin')) {
    const { count } = await prisma.userLogin.deleteMany({
      where: { loginAt: { lt: daysAgo(s.loginHistoryRetentionDays) } },
    })
    result.userLogin = count
  }
  if (!tables || tables.includes('dailyInsight')) {
    const { count } = await prisma.dailyInsight.deleteMany({
      where: { createdAt: { lt: daysAgo(s.dailyInsightRetentionDays) } },
    })
    result.dailyInsight = count
  }
  if (!tables || tables.includes('emailLog')) {
    const { count } = await prisma.emailLog.deleteMany({
      where: { createdAt: { lt: daysAgo(s.emailLogRetentionDays) } },
    })
    result.emailLog = count
  }
  if (!tables || tables.includes('socialImages')) {
    // En el cron no corremos VACUUM FULL (toma lock); el hueco que deja el
    // DELETE se reutiliza con las próximas imágenes. El VACUUM manual está en
    // SuperAdmin → Almacenamiento para recuperar disco físico cuando haga falta.
    const { deleted } = await cleanupOrphanImages({
      olderThanDays: s.socialImageOrphanRetentionDays,
      vacuum: false,
    })
    result.socialImages = deleted
  }
  if ((!tables || tables.includes('serpSnapshots')) && s.serpSnapshotRetentionDays > 0) {
    const { count } = await prisma.serpSnapshot.deleteMany({
      where: { capturedAt: { lt: daysAgo(s.serpSnapshotRetentionDays) } },
    })
    result.serpSnapshots = count
  }
  if ((!tables || tables.includes('followerLogs')) && s.followerLogRetentionDays > 0) {
    const cutoff = daysAgo(s.followerLogRetentionDays)
    const counts = await Promise.all(
      FOLLOWER_LOG_MODELS.map(m => prisma[m].deleteMany({ where: { createdAt: { lt: cutoff } } }))
    )
    result.followerLogs = counts.reduce((a, r) => a + r.count, 0)
  }
  if ((!tables || tables.includes('conversionEvents')) && s.conversionEventRetentionDays > 0) {
    const { count } = await prisma.conversionEvent.deleteMany({
      where: { createdAt: { lt: daysAgo(s.conversionEventRetentionDays) } },
    })
    result.conversionEvents = count
  }
  if ((!tables || tables.includes('accessLogs')) && s.accessLogRetentionDays > 0) {
    const { count } = await prisma.projectAccessLog.deleteMany({ where: revealLogsOlderThan(s) })
    result.accessLogs = count
  }
  if ((!tables || tables.includes('mcpAuthFailures')) && s.mcpAuthFailureRetentionDays > 0) {
    const { count } = await prisma.mcpAuthFailure.deleteMany({
      where: { lastAt: { lt: daysAgo(s.mcpAuthFailureRetentionDays) } },
    })
    result.mcpAuthFailures = count
  }
  if (!tables || tables.includes('contentAssetsPending')) {
    const hours = await getSetting('contentAssetPendingRetentionHours')
    const stale = await prisma.contentAsset.findMany({
      where:  { status: 'pending', createdAt: { lt: hoursAgo(hours) } },
      select: { id: true, objectKey: true, posterKey: true },
    })
    // R2 primero (best-effort, DeleteObjects es idempotente si el objeto nunca
    // llegó a subirse), recién después las filas — mismo orden que el borrado
    // explícito de assets/piezas.
    await objectStorage.deleteObjects(stale.flatMap(a => [a.objectKey, a.posterKey].filter(Boolean)))
    const { count } = await prisma.contentAsset.deleteMany({ where: { id: { in: stale.map(a => a.id) } } })
    result.contentAssetsPending = count
  }
  if (!tables || tables.includes('contentPiecesTrash')) {
    const days = await getSetting('contentPieceTrashRetentionDays')
    const pieces = await prisma.contentPiece.findMany({
      where:  { deletedAt: { lt: daysAgo(days) } },
      select: { id: true, assets: { select: { objectKey: true, posterKey: true } } },
    })
    // Primero las filas (el DELETE de ContentPiece cascadea ContentAsset/
    // ContentComment/ContentStatusEvent), después R2 y solo lo que nadie más usa:
    // la copia de la Nube comparte el objeto (lib/sharedObjects.js).
    const { count } = await prisma.contentPiece.deleteMany({ where: { id: { in: pieces.map(p => p.id) } } })
    await deleteUnreferencedObjects(pieces.flatMap(p => p.assets.flatMap(a => [a.objectKey, a.posterKey])))
    result.contentPiecesTrash = count
  }
  if (!tables || tables.includes('projectFilesPending')) {
    const hours = await getSetting('projectFilesPendingRetentionHours')
    const stale = await prisma.projectFile.findMany({
      where:  { type: 'file', status: 'pending', createdAt: { lt: hoursAgo(hours) } },
      select: { id: true, objectKey: true, posterKey: true, workspaceId: true },
    })
    await objectStorage.deleteObjects(stale.flatMap(f => [f.objectKey, ownedThumbKey(f.posterKey, f.workspaceId)].filter(Boolean)))
    const { count } = await prisma.projectFile.deleteMany({ where: { id: { in: stale.map(f => f.id) } } })
    result.projectFilesPending = count
  }
  if (!tables || tables.includes('projectFilesTrash')) {
    const days = await getSetting('projectFileTrashRetentionDays')
    const cutoff = daysAgo(days)
    // Las keys de CADA archivo vencido (carpeta o nivel, no importa — solo
    // type:'file' tiene objectKey), sin importar si es "raíz" de su subárbol
    // borrado o un descendiente: el Cascade de Postgres solo borra filas, nunca
    // bytes de R2. Se borran de R2 después de las filas y solo si nadie más las
    // usa (el asset de la pieza comparte el objeto — lib/sharedObjects.js).
    const staleFiles = await prisma.projectFile.findMany({
      where:  { type: 'file', deletedAt: { lt: cutoff } },
      select: { objectKey: true, posterKey: true },
    })
    // Solo hace falta borrar las filas "raíz" del subárbol vencido (padre no
    // vencido/borrado, o sin padre) — el Cascade de Postgres se encarga del
    // resto del subárbol, ya limpiado de R2 arriba.
    const staleRoots = await prisma.projectFile.findMany({
      where:  { deletedAt: { lt: cutoff }, OR: [{ parentId: null }, { parent: { deletedAt: null } }] },
      select: { id: true },
    })
    const { count } = await prisma.projectFile.deleteMany({ where: { id: { in: staleRoots.map(f => f.id) } } })
    await deleteUnreferencedObjects(staleFiles.flatMap(f => [f.objectKey, f.posterKey]))
    result.projectFilesTrash = count
  }
  if (!tables || tables.includes('chatAttachments')) {
    const days = await getSetting('chatAttachmentRetentionDays')
    const stale = await prisma.chatAttachment.findMany({
      where:  { createdAt: { lt: daysAgo(days) } },
      select: { id: true, objectKey: true },
    })
    // R2 primero, después las filas — el mensaje en sí no se toca, solo
    // desaparece su adjunto.
    await objectStorage.deleteObjects(stale.map(a => a.objectKey).filter(Boolean))
    const { count } = await prisma.chatAttachment.deleteMany({ where: { id: { in: stale.map(a => a.id) } } })
    result.chatAttachments = count
  }

  return result
}

module.exports = { previewWeeklyCleanup, runWeeklyCleanup, RETENTION_KEYS }
