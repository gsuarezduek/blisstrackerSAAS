// Orígenes de lead: el catálogo base + los personalizados del workspace
// (Workspace.salesCustomOrigins, ver lib/salesCatalog.js). Leer lo puede
// cualquiera del equipo comercial (los selects lo necesitan); crear, renombrar
// y borrar, solo admin/owner (lo protege el router).
const prisma = require('../../lib/prisma')
const {
  LEAD_ORIGIN_KEYS, MAX_CUSTOM_ORIGINS, MAX_ORIGIN_LABEL,
  customOriginsOf, leadOriginsFor, makeCustomOriginKey,
} = require('../../lib/salesCatalog')

async function leadCounts(workspaceId) {
  const rows = await prisma.lead.groupBy({ by: ['origin'], where: { workspaceId }, _count: { _all: true } })
  return Object.fromEntries(rows.filter(r => r.origin).map(r => [r.origin, r._count._all]))
}

async function respondList(req, res, workspace) {
  const counts = await leadCounts(req.workspace.id)
  res.json(leadOriginsFor(workspace).map(o => ({ ...o, leadCount: counts[o.key] || 0 })))
}

async function freshWorkspace(id) {
  return prisma.workspace.findUnique({ where: { id }, select: { id: true, salesCustomOrigins: true } })
}

function cleanLabel(raw) {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, MAX_ORIGIN_LABEL) : ''
}

function labelTaken(origins, label, exceptKey = null) {
  const l = label.toLowerCase()
  return origins.some(o => o.key !== exceptKey && o.label.toLowerCase() === l)
}

async function save(workspaceId, list) {
  return prisma.workspace.update({
    where: { id: workspaceId },
    data: { salesCustomOrigins: list },
    select: { id: true, salesCustomOrigins: true },
  })
}

// GET /api/ventas/origins → [{ key, label, custom, leadCount }]
async function listOrigins(req, res, next) {
  try {
    await respondList(req, res, req.workspace)
  } catch (err) { next(err) }
}

// POST /api/ventas/origins { label }
async function createOrigin(req, res, next) {
  try {
    const label = cleanLabel(req.body?.label)
    if (!label) return res.status(400).json({ error: 'Poné un nombre para el origen' })
    const ws = await freshWorkspace(req.workspace.id)
    const custom = customOriginsOf(ws)
    if (custom.length >= MAX_CUSTOM_ORIGINS) return res.status(400).json({ error: `Hay un máximo de ${MAX_CUSTOM_ORIGINS} orígenes propios` })
    if (labelTaken(leadOriginsFor(ws), label)) return res.status(409).json({ error: 'Ya existe un origen con ese nombre' })
    const key = makeCustomOriginKey(label, [...LEAD_ORIGIN_KEYS, ...custom.map(o => o.key)])
    const updated = await save(ws.id, [...custom, { key, label }])
    await respondList(req, res.status(201), updated)
  } catch (err) { next(err) }
}

// PATCH /api/ventas/origins/:key { label } — renombra; la key (lo que guardan los leads) no cambia.
async function renameOrigin(req, res, next) {
  try {
    const label = cleanLabel(req.body?.label)
    if (!label) return res.status(400).json({ error: 'Poné un nombre para el origen' })
    const ws = await freshWorkspace(req.workspace.id)
    const custom = customOriginsOf(ws)
    if (!custom.some(o => o.key === req.params.key)) return res.status(404).json({ error: 'Origen no encontrado (los del catálogo base no se editan)' })
    if (labelTaken(leadOriginsFor(ws), label, req.params.key)) return res.status(409).json({ error: 'Ya existe un origen con ese nombre' })
    const updated = await save(ws.id, custom.map(o => (o.key === req.params.key ? { ...o, label } : o)))
    await respondList(req, res, updated)
  } catch (err) { next(err) }
}

// DELETE /api/ventas/origins/:key — solo si ningún lead lo usa (si no, esos
// leads quedarían mostrando una key cruda). Para cambiarle el nombre, renombrar.
async function deleteOrigin(req, res, next) {
  try {
    const ws = await freshWorkspace(req.workspace.id)
    const custom = customOriginsOf(ws)
    if (!custom.some(o => o.key === req.params.key)) return res.status(404).json({ error: 'Origen no encontrado (los del catálogo base no se borran)' })
    const used = await prisma.lead.count({ where: { workspaceId: ws.id, origin: req.params.key } })
    if (used > 0) {
      return res.status(409).json({ error: `Lo usan ${used} lead${used === 1 ? '' : 's'}: cambiales el origen antes de borrarlo, o renombralo.`, leadCount: used })
    }
    const updated = await save(ws.id, custom.filter(o => o.key !== req.params.key))
    await respondList(req, res, updated)
  } catch (err) { next(err) }
}

module.exports = { listOrigins, createOrigin, renameOrigin, deleteOrigin }
