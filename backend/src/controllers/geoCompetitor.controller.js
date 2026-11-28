const prisma = require('../lib/prisma')
const { assertTokenBudget } = require('../lib/claude')
const { runCompetitorAnalysis } = require('../services/geoCompetitor.service')
const { compareSignals, compareScores } = require('../lib/geoCompare')
const { normalizeSiteUrl, sameSite, bareHost } = require('../lib/geoCompetitorUrl')

// GEO de un competidor — /api/marketing/projects/:id/geo/competitor-audits. El gate de
// proyecto privado y de Marketing apagado lo resuelve requireProjectModulePrefix en
// marketing.routes.js. Ver GeoCompetitorAudit en schema.prisma.

const MAX_NAME_LEN = 80
// Una corrida colgada (el proceso se reinició a mitad) no puede trabar el botón para
// siempre: pasado este tiempo deja de contar como "en curso".
const STALE_RUNNING_MS = 15 * 60 * 1000

const LIST_SELECT = {
  id: true, competitorName: true, url: true, status: true, score: true,
  errorMsg: true, createdAt: true, updatedAt: true,
}

function parse(v, fallback) {
  try { return v ? JSON.parse(v) : fallback } catch { return fallback }
}

/** POST — body: { competitorId } (de Visibilidad IA) o { url, name? } */
async function runCompetitorAudit(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId   = Number(req.params.id)

    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId }, select: { id: true, websiteUrl: true },
    })
    if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })
    const ownUrl = normalizeSiteUrl(project.websiteUrl)
    if (!ownUrl) return res.status(400).json({ error: 'El proyecto no tiene una URL configurada: cargala en Info para poder comparar.' })

    let url
    let name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : ''
    if (req.body?.competitorId != null) {
      const competitor = await prisma.geoVisibilityCompetitor.findFirst({
        where: { id: Number(req.body.competitorId), projectId, workspaceId },
      })
      if (!competitor) return res.status(404).json({ error: 'Competidor no encontrado' })
      url = normalizeSiteUrl(competitor.domain)
      if (!url) return res.status(400).json({ error: `"${competitor.name}" no tiene un dominio cargado. Pegá la URL de su sitio.` })
      name = name || competitor.name
    } else {
      url = normalizeSiteUrl(req.body?.url)
      if (!url) return res.status(400).json({ error: 'Pegá la URL del sitio del competidor.' })
    }
    if (sameSite(url, ownUrl)) return res.status(400).json({ error: 'Esa es la URL del sitio del proyecto, no la de un competidor.' })
    name = (name || bareHost(url)).slice(0, MAX_NAME_LEN)

    const running = await prisma.geoCompetitorAudit.findFirst({
      where: {
        projectId, workspaceId, status: { in: ['pending', 'running'] },
        createdAt: { gte: new Date(Date.now() - STALE_RUNNING_MS) },
      },
      select: { id: true },
    })
    if (running) return res.status(409).json({ error: 'Ya hay una comparación en curso para este proyecto. Esperá a que termine.', auditId: running.id })

    await assertTokenBudget(workspaceId)

    const audit = await prisma.geoCompetitorAudit.create({
      data: { workspaceId, projectId, competitorName: name, url, status: 'pending', createdById: req.user.userId },
      select: LIST_SELECT,
    })
    setImmediate(() => runCompetitorAnalysis(audit.id, {
      workspaceId, projectId, userId: req.user.userId, url, competitorName: name,
    }))
    res.status(201).json({ auditId: audit.id, ...audit })
  } catch (err) {
    if (err.status === 429) return res.status(429).json({ error: err.message, code: err.code })
    next(err)
  }
}

/** GET — las últimas 20 comparaciones del proyecto */
async function listCompetitorAudits(req, res, next) {
  try {
    const audits = await prisma.geoCompetitorAudit.findMany({
      where:   { projectId: Number(req.params.id), workspaceId: req.workspace.id },
      orderBy: { createdAt: 'desc' },
      take:    20,
      select:  LIST_SELECT,
    })
    res.json(audits)
  } catch (err) { next(err) }
}

/** GET /:auditId — el análisis del competidor + la comparación con el sitio propio */
async function getCompetitorAudit(req, res, next) {
  try {
    const audit = await prisma.geoCompetitorAudit.findFirst({
      where: { id: Number(req.params.auditId), projectId: Number(req.params.id), workspaceId: req.workspace.id },
    })
    if (!audit) return res.status(404).json({ error: 'Comparación no encontrada' })

    const { rawData, findings, ...fields } = audit
    if (audit.status !== 'completed') return res.json({ ...fields, findings: [], comparison: null })

    const raw = parse(rawData, {})
    res.json({
      ...fields,
      findings:        parse(findings, []),
      negativeSignals: raw.negativeSignals ?? [],
      ownUrl:          raw.ownUrl ?? null,
      // La foto del diagnóstico propio al momento de comparar (null si nunca se corrió).
      ownAudit:        raw.ownAudit ? { id: raw.ownAudit.id, score: raw.ownAudit.score, createdAt: raw.ownAudit.createdAt } : null,
      ownSiteRead:     raw.ownSignals != null,
      comparison: {
        scores:  compareScores(raw.ownAudit, audit),
        signals: compareSignals(raw.ownSignals, raw.competitorSignals),
        pagesCrawled: {
          own:        raw.ownSignals?.pagesCrawled ?? null,
          competitor: raw.competitorSignals?.pagesCrawled ?? null,
        },
      },
    })
  } catch (err) { next(err) }
}

/** DELETE /:auditId */
async function deleteCompetitorAudit(req, res, next) {
  try {
    const audit = await prisma.geoCompetitorAudit.findFirst({
      where: { id: Number(req.params.auditId), projectId: Number(req.params.id), workspaceId: req.workspace.id },
      select: { id: true },
    })
    if (!audit) return res.status(404).json({ error: 'Comparación no encontrada' })
    await prisma.geoCompetitorAudit.delete({ where: { id: audit.id } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { runCompetitorAudit, listCompetitorAudits, getCompetitorAudit, deleteCompetitorAudit, STALE_RUNNING_MS }
