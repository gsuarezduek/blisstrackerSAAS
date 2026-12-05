const prisma = require('../lib/prisma')
const { isAdmin } = require('../lib/projectAccess')
const {
  normalizeName, assertCanLinkProject, assertUniqueFolder, getOwnFolder,
  moveAgents: moveAgentsService, updateFolder, deleteFolder,
} = require('../services/agentFolders.service')

// Carpetas de agentes: personales (dueño = req.user.userId en req.workspace.id). Las
// reglas de qué pasa con el equipo de los proyectos viven en agentFolders.service.js;
// ver "Carpetas de agentes" en docs/claude/agentes-ia.md.

function actorOf(req) {
  return { userId: req.user.userId, isAdmin: isAdmin(req) }
}

function sendError(res, next, err) {
  if (err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
  next(err)
}

const FOLDER_INCLUDE = {
  project: { select: { id: true, name: true, active: true } },
  // Solo agentes vivos: los revocados se ven aparte, fuera de las carpetas.
  _count: { select: { agents: { where: { revokedAt: null } } } },
}

function shapeFolder(f, viaFolderCount = 0) {
  return {
    id: f.id,
    name: f.name,
    projectId: f.projectId,
    project: f.project ?? null,
    sortOrder: f.sortOrder,
    archivedAt: f.archivedAt,
    createdAt: f.createdAt,
    agentCount: f._count?.agents ?? 0,
    // Cuántos de sus agentes están en el equipo del proyecto POR la carpeta: los que
    // saldrían si se borra, archiva o desvincula. Lo usa el diálogo de confirmación.
    viaFolderCount,
  }
}

async function loadShaped(workspaceId, userId, where = {}) {
  const folders = await prisma.agentFolder.findMany({
    where: { workspaceId, userId, ...where },
    include: FOLDER_INCLUDE,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })
  const linked = folders.filter(f => f.projectId && !f.archivedAt)
  const counts = new Map()
  if (linked.length) {
    const rows = await prisma.projectAgent.findMany({
      where: { viaFolder: true, agent: { folderId: { in: linked.map(f => f.id) }, revokedAt: null } },
      select: { projectId: true, agent: { select: { folderId: true } } },
    })
    const byId = new Map(linked.map(f => [f.id, f]))
    for (const r of rows) {
      const f = byId.get(r.agent.folderId)
      if (f && f.projectId === r.projectId) counts.set(f.id, (counts.get(f.id) ?? 0) + 1)
    }
  }
  return folders.map(f => shapeFolder(f, counts.get(f.id) ?? 0))
}

// GET /api/agent-folders — mis carpetas (archivadas incluidas, con `archivedAt`).
async function listFolders(req, res, next) {
  try {
    res.json(await loadShaped(req.workspace.id, req.user.userId))
  } catch (err) { next(err) }
}

// POST /api/agent-folders  { name?, projectId? } — vinculada, el nombre por default es
// el del proyecto.
async function createFolder(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const { projectId } = req.body ?? {}
    let name = normalizeName(req.body?.name)

    let project = null
    if (projectId !== undefined && projectId !== null && projectId !== '') {
      project = await assertCanLinkProject({ workspaceId, actor: actorOf(req), projectId })
      if (!name) name = normalizeName(project.name)
    }
    if (!name) return res.status(400).json({ error: 'Ponele un nombre a la carpeta' })

    await assertUniqueFolder({ workspaceId, userId, name, projectId: project?.id ?? null })

    // Al final de la lista: un sortOrder más que la última.
    const last = await prisma.agentFolder.findFirst({
      where: { workspaceId, userId }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true },
    })
    const created = await prisma.agentFolder.create({
      data: { workspaceId, userId, name, projectId: project?.id ?? null, sortOrder: (last?.sortOrder ?? -1) + 1 },
    })
    const [shaped] = await loadShaped(workspaceId, userId, { id: created.id })
    res.status(201).json(shaped)
  } catch (err) { sendError(res, next, err) }
}

// PATCH /api/agent-folders/:id  { name?, projectId?: number|null, sortOrder?, archived? }
async function patchFolder(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const folder = await getOwnFolder({ workspaceId, userId, folderId: req.params.id })
    const body = req.body ?? {}
    const next_ = {}

    if (body.name !== undefined) {
      const name = normalizeName(body.name)
      if (!name) return res.status(400).json({ error: 'El nombre no puede quedar vacío' })
      next_.name = name
    }

    if (body.projectId !== undefined) {
      if (body.projectId === null || body.projectId === '') {
        next_.projectId = null
      } else {
        const project = await assertCanLinkProject({ workspaceId, actor: actorOf(req), projectId: body.projectId })
        next_.projectId = project.id
        // Vincular sin nombre explícito: la carpeta toma el del proyecto, que es lo que
        // la UI muestra de ahí en más.
        if (next_.name === undefined) next_.name = normalizeName(project.name)
      }
    }

    if (body.sortOrder !== undefined) {
      const n = Number(body.sortOrder)
      if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: 'sortOrder inválido' })
      next_.sortOrder = n
    }

    if (body.archived !== undefined) {
      const archive = !!body.archived
      if (archive && !folder.archivedAt) next_.archivedAt = new Date()
      if (!archive && folder.archivedAt) next_.archivedAt = null
    }

    if (!Object.keys(next_).length) return res.status(400).json({ error: 'Nada que actualizar' })

    // Si después del cambio la carpeta queda activa, tiene que respetar la unicidad
    // (renombrar, vincular o desarchivar pueden chocar con otra).
    const willBeArchived = next_.archivedAt !== undefined ? next_.archivedAt : folder.archivedAt
    if (!willBeArchived && (next_.name !== undefined || next_.projectId !== undefined || next_.archivedAt === null)) {
      await assertUniqueFolder({
        workspaceId, userId,
        name: next_.name ?? folder.name,
        projectId: next_.projectId !== undefined ? next_.projectId : folder.projectId,
        excludeId: folder.id,
      })
      // Desarchivar una carpeta vinculada la vuelve a sumar al equipo: misma regla que
      // vincular (puede que ya no esté en ese proyecto o que se haya desactivado).
      if (next_.archivedAt === null && folder.projectId && next_.projectId === undefined) {
        await assertCanLinkProject({ workspaceId, actor: actorOf(req), projectId: folder.projectId })
      }
    }

    await updateFolder(folder, next_)
    const [shaped] = await loadShaped(workspaceId, userId, { id: folder.id })
    res.json(shaped)
  } catch (err) { sendError(res, next, err) }
}

// DELETE /api/agent-folders/:id — sus agentes pasan a "Sin carpeta". Devuelve cuántos
// dejaron el equipo del proyecto (el diálogo ya lo anticipó con `viaFolderCount`).
async function removeFolder(req, res, next) {
  try {
    const folder = await getOwnFolder({ workspaceId: req.workspace.id, userId: req.user.userId, folderId: req.params.id })
    const { removedFromTeam } = await deleteFolder(folder)
    res.json({ ok: true, removedFromTeam })
  } catch (err) { sendError(res, next, err) }
}

// POST /api/agent-folders/:id/agents  { agentIds } — mover en bloque a esta carpeta.
async function moveAgentsToFolder(req, res, next) {
  try {
    const result = await moveAgentsService({
      workspaceId: req.workspace.id,
      userId: req.user.userId,
      agentIds: req.body?.agentIds,
      folderId: req.params.id,
    })
    res.json(result)
  } catch (err) { sendError(res, next, err) }
}

module.exports = { listFolders, createFolder, patchFolder, removeFolder, moveAgentsToFolder, shapeFolder }
