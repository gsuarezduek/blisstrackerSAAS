/**
 * Limpieza anual de Contenido — lo que ve y hace el admin durante enero.
 * La lógica vive en services/contentRetention.service.js.
 *
 *   GET  /api/workspaces/current/content-retention                               estado
 *   POST /api/workspaces/current/content-retention/projects/:projectId/download-link  { part }
 *   POST /api/workspaces/current/content-retention/projects/:projectId/purge     "Borrar ahora"
 *   GET  /api/public/content-retention/zip?token=…                               el ZIP
 *
 * La descarga va por un link con token y no por la API autenticada: un ZIP de un
 * año de videos puede pesar GB, y pedirlo por XHR lo cargaría entero en la memoria
 * de la pestaña. Con un link, el navegador lo baja como descarga nativa, directo
 * a disco. El token es de propósito acotado (`purpose`, ver lib/jwt.js): sirve
 * solo para esa parte de ese proyecto, por 15 minutos, y nunca como sesión.
 */
const jwt = require('jsonwebtoken')
const archiver = require('archiver')
const prisma = require('../../lib/prisma')
const objectStorage = require('../../services/objectStorage.service')
const { safeContentDisposition } = require('../../lib/contentDisposition')
const retention = require('../../services/contentRetention.service')

const LINK_TTL = '15m'

function parseProjectId(raw) {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

async function loadProjectGroup(workspaceId, projectId, year) {
  const groups = retention.groupByProject(await retention.collectCandidates(workspaceId, year, { projectId }))
  return groups.get(projectId) || null
}

async function getStatus(req, res, next) {
  try {
    res.json(await retention.getStatus(req.workspace.id))
  } catch (err) { next(err) }
}

async function createDownloadLink(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = parseProjectId(req.params.projectId)
    const part = Number(req.body?.part)
    if (!projectId || !Number.isInteger(part) || part < 1) return res.status(400).json({ error: 'Parte inválida' })

    const run = await retention.activeRun(workspaceId)
    if (!run) return res.status(409).json({ error: 'No hay una limpieza de Contenido en curso', code: 'NO_ACTIVE_RETENTION' })

    const group = await loadProjectGroup(workspaceId, projectId, run.year)
    const parts = group ? retention.buildParts(group) : []
    if (!parts.find(p => p.part === part)) return res.status(404).json({ error: 'No hay archivos para descargar en esa parte' })

    const token = jwt.sign(
      { purpose: retention.DOWNLOAD_PURPOSE, workspaceId, projectId, year: run.year, part, userId: req.user.userId },
      process.env.JWT_SECRET,
      { expiresIn: LINK_TTL, algorithm: 'HS256' },
    )

    // Se registra al pedir el link: el servidor no se entera de si la descarga
    // terminó. Alcanza para mostrar "descargado" y avisar antes de borrar.
    const entry = { part, at: new Date().toISOString(), userId: req.user.userId, userName: req.user.name || null }
    const existing = await prisma.contentRetentionProject.findUnique({
      where: { runId_projectId: { runId: run.id, projectId } }, select: { downloads: true },
    })
    const downloads = [...(Array.isArray(existing?.downloads) ? existing.downloads : []), entry].slice(-50)
    await prisma.contentRetentionProject.upsert({
      where: { runId_projectId: { runId: run.id, projectId } },
      create: { runId: run.id, workspaceId, projectId, downloads },
      update: { downloads },
    })

    res.json({ url: `/public/content-retention/zip?token=${encodeURIComponent(token)}` })
  } catch (err) { next(err) }
}

async function purgeNow(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = parseProjectId(req.params.projectId)
    if (!projectId) return res.status(400).json({ error: 'Proyecto inválido' })

    const run = await retention.activeRun(workspaceId)
    if (!run) return res.status(409).json({ error: 'No hay una limpieza de Contenido en curso', code: 'NO_ACTIVE_RETENTION' })
    const project = await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { id: true } })
    if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })

    const result = await retention.purgeProjectFiles({ workspaceId, projectId, year: run.year })
    if (result.files) {
      await retention.recordProjectPurge(run, projectId, result, { id: req.user.userId, name: req.user.name || null })
    }
    res.json(result)
  } catch (err) { next(err) }
}

/** GET /api/public/content-retention/zip?token=… — arma la parte al vuelo y la streamea. */
async function downloadZip(req, res, next) {
  let claims
  try {
    claims = jwt.verify(String(req.query.token || ''), process.env.JWT_SECRET, { algorithms: ['HS256'] })
    if (claims.purpose !== retention.DOWNLOAD_PURPOSE) throw new Error('purpose')
  } catch {
    return res.status(401).send('El link de descarga venció o no es válido. Volvé a pedirlo desde Preferencias → Global.')
  }
  try {
    const { workspaceId, projectId, year, part } = claims
    const run = await prisma.contentRetentionRun.findUnique({ where: { workspaceId_year: { workspaceId, year } } })
    if (!run || run.purgedAt) return res.status(410).send('Estos archivos ya se borraron.')

    const [group, project] = await Promise.all([
      loadProjectGroup(workspaceId, projectId, year),
      prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { name: true } }),
    ])
    const parts = group ? retention.buildParts(group) : []
    const chosen = parts.find(p => p.part === part)
    if (!chosen || !project) return res.status(404).send('No hay archivos para descargar.')

    const suffix = parts.length > 1 ? ` - parte ${part} de ${parts.length}` : ''
    const zipName = `${project.name} - Contenido ${year - 1}${suffix}.zip`
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', safeContentDisposition(zipName, { type: 'attachment' }))

    const archive = archiver('zip', { zlib: { level: 0 } }) // fotos y videos ya vienen comprimidos
    archive.on('warning', () => {})
    archive.on('error', err => { if (!res.headersSent) next(err); else res.destroy(err) })
    archive.pipe(res)

    for (const item of retention.zipPaths(chosen.items)) {
      try {
        if (item.objectKey) {
          const { body } = await objectStorage.getObjectStream(item.objectKey)
          archive.append(body, { name: item.zipPath })
        } else if (item.kind === 'asset') {
          // Imagen vieja guardada en la base (sin R2).
          const row = await prisma.contentAsset.findUnique({ where: { id: item.id }, select: { imageData: true } })
          if (row?.imageData) archive.append(Buffer.from(row.imageData), { name: item.zipPath })
        }
      } catch {
        // objeto faltante en R2: se omite, el resto del ZIP sigue
      }
    }
    await archive.finalize()
  } catch (err) { next(err) }
}

module.exports = { getStatus, createDownloadLink, purgeNow, downloadZip }
