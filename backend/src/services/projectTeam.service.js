const prisma = require('../lib/prisma')

/**
 * Equipo de un proyecto (personas = ProjectMember, agentes = ProjectAgent): criterio
 * único para validar y aplicar un cambio, compartido por el `PUT /api/projects/:id` de
 * admin y por `PUT /api/projects/:id/team`, que también puede usar cualquier miembro
 * del equipo (ver "Quién edita el equipo" en docs/claude/proyectos.md).
 *
 * El body trae la lista COMPLETA de cada clave (la lista ES el equipo), pero se aplica
 * como un diff: se borra solo lo que salió y se crea solo lo que entró. Eso importa por
 * dos cosas:
 *  - Las filas de agentes revocados no se tocan. El roster (y por lo tanto la lista que
 *    manda el frontend) ya no los incluye, pero su ProjectAgent se conserva a propósito
 *    para que su ficha siga mostrando dónde trabajó (la lectura los filtra).
 *  - Una fila que sigue en el equipo no se recrea, así que no pierde lo que tenga además
 *    de las dos claves.
 */

// Entero POSITIVO, no solo entero: Number(null) es 0 y se colaba como id.
function toIds(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map(Number).filter(n => Number.isInteger(n) && n > 0))]
}

function forbidden(message, code) {
  const err = new Error(message)
  err.status = 403
  err.code = code
  return err
}

/**
 * Calcula el cambio sin escribir nada. Una clave ausente (`undefined`) no se toca.
 *
 * Validación de lo que ENTRA (los ids vienen del body): una persona tiene que ser
 * miembro activo de este workspace y un agente tiene que ser de este workspace y no
 * estar revocado. Lo inválido se descarta en silencio, igual que siempre hizo el PUT.
 *
 * Lo que SALE: un admin/owner saca a cualquiera. Un miembro del equipo puede sacar
 * agentes y sacarse a sí mismo, pero no a otras personas (403 TEAM_REMOVE_FORBIDDEN).
 *
 * @returns {{ addMemberIds:number[], removeMemberIds:number[], addAgentIds:number[], removeAgentIds:number[] }}
 */
async function planTeamChange({ projectId, workspaceId, actorId, actorIsAdmin, memberIds, agentIds }) {
  const plan = { addMemberIds: [], removeMemberIds: [], addAgentIds: [], removeAgentIds: [] }

  if (memberIds !== undefined) {
    const wanted = toIds(memberIds)
    const current = await prisma.projectMember.findMany({ where: { projectId }, select: { userId: true } })
    const currentIds = new Set(current.map(m => m.userId))
    const wantedSet = new Set(wanted)

    plan.removeMemberIds = [...currentIds].filter(id => !wantedSet.has(id))
    if (!actorIsAdmin && plan.removeMemberIds.some(id => id !== actorId)) {
      throw forbidden(
        'Solo un admin puede sacar a otra persona del equipo. Vos podés sumar gente y salir vos.',
        'TEAM_REMOVE_FORBIDDEN',
      )
    }

    const candidates = wanted.filter(id => !currentIds.has(id))
    if (candidates.length) {
      const valid = await prisma.workspaceMember.findMany({
        where: { workspaceId, userId: { in: candidates }, active: true },
        select: { userId: true },
      })
      const validSet = new Set(valid.map(v => v.userId))
      plan.addMemberIds = candidates.filter(id => validSet.has(id))
    }
  }

  if (agentIds !== undefined) {
    const wanted = new Set(toIds(agentIds))
    // Solo los agentes vivos cuentan como "equipo actual": los revocados no viajan en
    // la lista y no hay que interpretarlo como que alguien los sacó.
    const current = await prisma.projectAgent.findMany({
      where: { projectId, agent: { revokedAt: null } },
      select: { agentId: true },
    })
    const currentIds = new Set(current.map(a => a.agentId))
    plan.removeAgentIds = [...currentIds].filter(id => !wanted.has(id))

    const candidates = [...wanted].filter(id => !currentIds.has(id))
    if (candidates.length) {
      const valid = await prisma.mcpToken.findMany({
        where: { id: { in: candidates }, workspaceId, revokedAt: null },
        select: { id: true },
      })
      const validSet = new Set(valid.map(v => v.id))
      plan.addAgentIds = candidates.filter(id => validSet.has(id))
    }
  }

  return plan
}

/** Las escrituras del plan, para meter en un `prisma.$transaction([...])`. */
function teamWrites(projectId, plan) {
  const ops = []
  if (plan.removeMemberIds.length) {
    ops.push(prisma.projectMember.deleteMany({ where: { projectId, userId: { in: plan.removeMemberIds } } }))
  }
  if (plan.addMemberIds.length) {
    ops.push(prisma.projectMember.createMany({
      data: plan.addMemberIds.map(userId => ({ projectId, userId })),
      skipDuplicates: true,
    }))
  }
  if (plan.removeAgentIds.length) {
    ops.push(prisma.projectAgent.deleteMany({ where: { projectId, agentId: { in: plan.removeAgentIds } } }))
  }
  if (plan.addAgentIds.length) {
    ops.push(prisma.projectAgent.createMany({
      data: plan.addAgentIds.map(agentId => ({ projectId, agentId })),
      skipDuplicates: true,
    }))
  }
  return ops
}

/**
 * Campana "te agregó al proyecto" para las personas que entraron. Nunca a quien hizo el
 * cambio (sumarse uno mismo no es una novedad). A los agentes no se les avisa: no tienen
 * campana y se enteran por whoami la próxima vez que se conectan.
 */
async function notifyAddedMembers({ plan, actorId, workspaceId, projectId, projectName }) {
  const userIds = plan.addMemberIds.filter(id => id !== actorId)
  if (!userIds.length) return
  await prisma.notification.createMany({
    data: userIds.map(userId => ({
      userId,
      actorId,
      workspaceId,
      projectId,
      type:    'ADDED_TO_PROJECT',
      message: `te agregó al proyecto "${projectName}"`,
    })),
  })
}

module.exports = { planTeamChange, teamWrites, notifyAddedMembers, toIds }
