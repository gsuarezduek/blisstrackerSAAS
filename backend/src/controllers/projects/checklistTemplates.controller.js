const prisma = require('../../lib/prisma')
const { isAdmin } = require('../../lib/projectAccess')
const { resolveProjectId } = require('./_shared')
const { parseChecklistInput, parseChecklistTemplate } = require('../../lib/taskChecklist')

// Plantillas de subtareas por proyecto (ChecklistTemplate). Mismo criterio de acceso que
// la Situación de la cuenta: leer, crear y editar está abierto a cualquier miembro del
// workspace que vea el proyecto (requireProjectAccess ya filtró los privados); borrar,
// solo admin/owner o quien la creó. Aplicarla a una tarea vive en
// tasks/checklist.controller.js (applyTemplate), porque lo que cambia es la tarea.

const MAX_TEMPLATES_PER_PROJECT = 30 // un selector con más que esto deja de servir para elegir
const MAX_NAME_LEN = 80

function httpError(status, message) {
  const err = new Error(message); err.status = status; return err
}

function sendError(res, next, err) {
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message })
  next(err)
}

async function resolveProject(req) {
  const projectId = req.project?.id ?? await resolveProjectId(req.params.id, req.workspace.id)
  if (!projectId) throw httpError(404, 'Proyecto no encontrado')
  return projectId
}

function shapeTemplate(req, t) {
  return {
    id: t.id,
    name: t.name,
    items: parseChecklistTemplate(t.items),
    createdBy: t.createdBy ?? null,
    updatedAt: t.updatedAt,
    canDelete: isAdmin(req) || (t.createdById != null && t.createdById === req.user.userId),
  }
}

const INCLUDE = { createdBy: { select: { id: true, name: true } } }

function readName(raw) {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : ''
  if (!name) throw httpError(400, 'Poné un nombre a la plantilla')
  return name.slice(0, MAX_NAME_LEN)
}

function readItems(raw) {
  const items = parseChecklistInput(raw)
  if (items.length === 0) throw httpError(400, 'La plantilla necesita al menos una subtarea')
  return JSON.stringify(items)
}

function isUniqueViolation(err) {
  return err?.code === 'P2002'
}

const DUPLICATE = 'Ya hay una plantilla con ese nombre en este proyecto'

/** GET /api/projects/:id/checklist-templates */
async function listTemplates(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const templates = await prisma.checklistTemplate.findMany({
      where: { projectId }, include: INCLUDE, orderBy: { name: 'asc' },
    })
    res.json({ templates: templates.map(t => shapeTemplate(req, t)) })
  } catch (err) { sendError(res, next, err) }
}

/** POST /api/projects/:id/checklist-templates — { name, items } (array o texto de varias líneas) */
async function createTemplate(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const name = readName(req.body?.name)
    const items = readItems(req.body?.items)

    const count = await prisma.checklistTemplate.count({ where: { projectId } })
    if (count >= MAX_TEMPLATES_PER_PROJECT) {
      throw httpError(400, `Un proyecto admite hasta ${MAX_TEMPLATES_PER_PROJECT} plantillas. Borrá alguna que ya no se use.`)
    }

    const template = await prisma.checklistTemplate.create({
      data: { projectId, name, items, createdById: req.user.userId },
      include: INCLUDE,
    })
    res.status(201).json(shapeTemplate(req, template))
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(409).json({ error: DUPLICATE })
    sendError(res, next, err)
  }
}

async function findOwnTemplate(req, projectId) {
  const template = await prisma.checklistTemplate.findFirst({
    where: { id: Number(req.params.templateId), projectId },
  })
  if (!template) throw httpError(404, 'Plantilla no encontrada')
  return template
}

/** PATCH /api/projects/:id/checklist-templates/:templateId — { name?, items? } */
async function updateTemplate(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const template = await findOwnTemplate(req, projectId)

    const data = {}
    if (req.body?.name !== undefined) data.name = readName(req.body.name)
    if (req.body?.items !== undefined) data.items = readItems(req.body.items)
    if (Object.keys(data).length === 0) throw httpError(400, 'Nada para actualizar')

    const updated = await prisma.checklistTemplate.update({
      where: { id: template.id }, data, include: INCLUDE,
    })
    res.json(shapeTemplate(req, updated))
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(409).json({ error: DUPLICATE })
    sendError(res, next, err)
  }
}

/** DELETE /api/projects/:id/checklist-templates/:templateId — admin/owner o quien la creó */
async function deleteTemplate(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const template = await findOwnTemplate(req, projectId)
    const allowed = isAdmin(req) || (template.createdById != null && template.createdById === req.user.userId)
    if (!allowed) throw httpError(403, 'Solo quien creó la plantilla o un admin puede borrarla')

    await prisma.checklistTemplate.delete({ where: { id: template.id } })
    res.json({ ok: true })
  } catch (err) { sendError(res, next, err) }
}

module.exports = {
  listTemplates, createTemplate, updateTemplate, deleteTemplate,
  MAX_TEMPLATES_PER_PROJECT,
}
