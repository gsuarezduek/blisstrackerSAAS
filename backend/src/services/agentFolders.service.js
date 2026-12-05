const prisma = require('../lib/prisma')

/**
 * Carpetas de agentes (AgentFolder) y su efecto sobre el equipo de los proyectos.
 *
 * Una carpeta es personal: ordena los agentes de su dueño en Preferencias → Agentes IA.
 * Si está vinculada a un proyecto, los agentes que están en ella se suman a su equipo
 * con `ProjectAgent.viaFolder = true`. Todas las reglas viven acá:
 *
 *  - ENTRAR a una carpeta vinculada a P: si no existe ProjectAgent(P, agente) se crea con
 *    viaFolder. Si ya existía cargada a mano, no se toca (`skipDuplicates`: no se degrada).
 *  - SALIR de una carpeta vinculada a P (moverlo, o desvincular, archivar o borrar la
 *    carpeta): se borra ProjectAgent(P, agente) SOLO si viaFolder. Una fila cargada a
 *    mano desde el proyecto nunca se toca.
 *  - Sacarlo desde el proyecto borra la fila venga de donde venga (projectTeam.service.js)
 *    y el agente sigue en la carpeta: no se vuelve a crear sola hasta que el agente se
 *    mueva o la carpeta se vuelva a vincular. Por eso esto se aplica en los EVENTOS de
 *    carpeta y no como una reconciliación periódica.
 *  - Solo cuentan los agentes vivos: un revocado no entra, y su fila (si tenía) se
 *    conserva como historial, igual que en el resto del producto (se filtra al leer).
 *  - Una carpeta archivada no aporta proyecto: archivar es salir, desarchivar es entrar.
 */

function httpError(status, message, code) {
  const err = new Error(message)
  err.status = status
  if (code) err.code = code
  return err
}

const NAME_MAX = 80

function normalizeName(raw) {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) : ''
}

// El proyecto que una carpeta le aporta a sus agentes (ninguno si está archivada).
function effectiveProjectId(folder) {
  if (!folder || folder.archivedAt) return null
  return folder.projectId ?? null
}

async function enterProject(tx, projectId, agentIds) {
  if (!projectId || !agentIds.length) return
  const live = await tx.mcpToken.findMany({
    where: { id: { in: agentIds }, revokedAt: null },
    select: { id: true },
  })
  if (!live.length) return
  await tx.projectAgent.createMany({
    data: live.map(a => ({ projectId, agentId: a.id, viaFolder: true })),
    skipDuplicates: true,
  })
}

async function leaveProject(tx, projectId, agentIds) {
  if (!projectId || !agentIds.length) return
  await tx.projectAgent.deleteMany({ where: { projectId, agentId: { in: agentIds }, viaFolder: true } })
}

async function liveAgentIdsInFolder(tx, folderId) {
  const rows = await tx.mcpToken.findMany({ where: { folderId, revokedAt: null }, select: { id: true } })
  return rows.map(r => r.id)
}

/**
 * Regla de la Fase 1 aplicada a la vinculación: el dueño de la carpeta tiene que ser
 * del equipo del proyecto o admin/owner. El proyecto tiene que ser de este workspace y
 * estar activo. Devuelve el proyecto ({ id, name }).
 */
async function assertCanLinkProject({ workspaceId, actor, projectId }) {
  const id = Number(projectId)
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Proyecto inválido')
  const project = await prisma.project.findFirst({
    where: { id, workspaceId },
    select: { id: true, name: true, active: true },
  })
  if (!project) throw httpError(404, 'Proyecto no encontrado')
  if (!project.active) throw httpError(400, 'El proyecto está inactivo: no se le pueden vincular carpetas.')
  if (!actor.isAdmin) {
    const member = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: id, userId: actor.userId } },
    })
    if (!member) {
      throw httpError(403, 'Solo podés vincular una carpeta a un proyecto donde estás en el equipo.', 'FOLDER_LINK_FORBIDDEN')
    }
  }
  return project
}

/**
 * Entre las carpetas NO archivadas del dueño: no repetir nombre (sin distinguir
 * mayúsculas) ni vincular dos al mismo proyecto. 409 si choca.
 */
async function assertUniqueFolder({ workspaceId, userId, name, projectId, excludeId = null }) {
  const folders = await prisma.agentFolder.findMany({
    where: { workspaceId, userId, archivedAt: null, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true, name: true, projectId: true },
  })
  const key = name.toLocaleLowerCase('es')
  if (folders.some(f => f.name.toLocaleLowerCase('es') === key)) {
    throw httpError(409, `Ya tenés una carpeta llamada «${name}».`, 'FOLDER_NAME_TAKEN')
  }
  if (projectId && folders.some(f => f.projectId === projectId)) {
    throw httpError(409, 'Ya tenés otra carpeta vinculada a ese proyecto.', 'FOLDER_PROJECT_TAKEN')
  }
}

/** Carpeta del dueño en este workspace, o 404. */
async function getOwnFolder({ workspaceId, userId, folderId }) {
  const id = Number(folderId)
  const folder = Number.isInteger(id) && id > 0
    ? await prisma.agentFolder.findFirst({ where: { id, workspaceId, userId } })
    : null
  if (!folder) throw httpError(404, 'Carpeta no encontrada')
  return folder
}

/**
 * Mueve agentes del dueño a una carpeta (`folderId`) o a "Sin carpeta" (`null`),
 * aplicando la salida del proyecto viejo y la entrada al nuevo.
 */
async function moveAgents({ workspaceId, userId, agentIds, folderId }) {
  const ids = [...new Set((agentIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0))]
  if (!ids.length) throw httpError(400, 'No hay agentes para mover')

  let target = null
  if (folderId !== null && folderId !== undefined) {
    target = await getOwnFolder({ workspaceId, userId, folderId })
    if (target.archivedAt) throw httpError(400, 'La carpeta está archivada: desarchivala antes de mover agentes ahí.')
  }

  const agents = await prisma.mcpToken.findMany({
    where: { id: { in: ids }, userId, workspaceId },
    select: { id: true, folderId: true, folder: { select: { projectId: true, archivedAt: true } } },
  })
  // Un id ajeno (de otra persona o de otro workspace) es indistinguible de uno inexistente.
  if (agents.length !== ids.length) throw httpError(404, 'Agente no encontrado')

  const targetProjectId = effectiveProjectId(target)
  const leaving = new Map() // projectId → agentIds
  const entering = []
  for (const a of agents) {
    const from = effectiveProjectId(a.folder)
    if (from === targetProjectId) continue
    if (from) leaving.set(from, [...(leaving.get(from) ?? []), a.id])
    if (targetProjectId) entering.push(a.id)
  }

  await prisma.$transaction(async (tx) => {
    for (const [projectId, agentIdsOut] of leaving) await leaveProject(tx, projectId, agentIdsOut)
    await enterProject(tx, targetProjectId, entering)
    await tx.mcpToken.updateMany({ where: { id: { in: ids } }, data: { folderId: target ? target.id : null } })
  })

  return { moved: ids.length, folderId: target ? target.id : null }
}

/**
 * Cambia lo que la carpeta aporta: proyecto vinculado y/o archivado. Aplica la salida
 * del proyecto efectivo viejo y la entrada al nuevo para sus agentes vivos.
 * `next` = { projectId?: number|null, archivedAt?: Date|null, name?: string, sortOrder?: number }
 */
async function updateFolder(folder, next) {
  const after = {
    projectId:  next.projectId  !== undefined ? next.projectId  : folder.projectId,
    archivedAt: next.archivedAt !== undefined ? next.archivedAt : folder.archivedAt,
  }
  const from = effectiveProjectId(folder)
  const to = effectiveProjectId(after)

  return prisma.$transaction(async (tx) => {
    if (from !== to) {
      const agentIds = await liveAgentIdsInFolder(tx, folder.id)
      await leaveProject(tx, from, agentIds)
      await enterProject(tx, to, agentIds)
    }
    const data = {}
    for (const k of ['name', 'projectId', 'archivedAt', 'sortOrder']) {
      if (next[k] !== undefined) data[k] = next[k]
    }
    return tx.agentFolder.update({ where: { id: folder.id }, data })
  })
}

/**
 * Borra la carpeta: sus agentes pasan a "Sin carpeta" y salen del equipo que les daba.
 * Devuelve cuántos dejaron el equipo.
 */
async function deleteFolder(folder) {
  const projectId = effectiveProjectId(folder)
  return prisma.$transaction(async (tx) => {
    let removedFromTeam = 0
    if (projectId) {
      const agentIds = await liveAgentIdsInFolder(tx, folder.id)
      if (agentIds.length) {
        const { count } = await tx.projectAgent.deleteMany({
          where: { projectId, agentId: { in: agentIds }, viaFolder: true },
        })
        removedFromTeam = count
      }
    }
    await tx.mcpToken.updateMany({ where: { folderId: folder.id }, data: { folderId: null } })
    await tx.agentFolder.delete({ where: { id: folder.id } })
    return { removedFromTeam }
  })
}

module.exports = {
  NAME_MAX,
  normalizeName,
  effectiveProjectId,
  assertCanLinkProject,
  assertUniqueFolder,
  getOwnFolder,
  moveAgents,
  updateFolder,
  deleteFolder,
  // para tests
  enterProject,
  leaveProject,
}
