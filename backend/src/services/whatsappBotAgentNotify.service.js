// Aviso en la campana cuando un AGENTE (MCP) cambia lo que el bot de WhatsApp
// gasta o hace solo: lo prende o lo pausa, le cambia el modelo o el tope
// mensual. Un agente lo hace con el mismo permiso que su dueño; lo que se suma
// es que nadie se entere tarde. Reciben el aviso quienes reciben los avisos del
// ámbito (lib/whatsappScope.js scopeRecipientIds: en un proyecto, su equipo con
// acceso al módulo) más el dueño del agente. Cuando lo cambia una persona no se
// avisa (lo sabe quien apretó el botón). Mismo patrón que
// services/mailing/agentLaunchNotify.js.
//
// Best-effort: la config ya se guardó cuando esto corre, así que un error acá se
// loguea y no cambia la respuesta.
const prisma = require('../lib/prisma')
const { emitTo } = require('../lib/socket')
const { requestAgentId, requestAgentName } = require('../controllers/tasks/_shared')
const { scopeRecipientIds } = require('../lib/whatsappScope')
const { botModel, DEFAULT_BOT_MODEL } = require('../lib/aiModels')

function fmtCap(v) {
  return v == null ? 'sin tope' : `USD ${Number(v).toLocaleString('es-AR')}`
}

/** Qué cambió de lo que se avisa, en palabras. Vacío = nada que avisar. */
function describeChanges(before, after) {
  const changes = []
  const wasOn = Boolean(before?.enabled)
  if (wasOn !== Boolean(after.enabled)) changes.push(after.enabled ? 'prendió el bot' : 'pausó el bot')
  const prevModel = before?.model || DEFAULT_BOT_MODEL
  if (after.model && after.model !== prevModel) {
    changes.push(`cambió el modelo de ${botModel(prevModel).name} a ${botModel(after.model).name}`)
  }
  const prevCap = before?.monthlyCostCapUsd == null ? null : Number(before.monthlyCostCapUsd)
  const nextCap = after.monthlyCostCapUsd == null ? null : Number(after.monthlyCostCapUsd)
  if (prevCap !== nextCap) changes.push(`cambió el tope mensual de ${fmtCap(prevCap)} a ${fmtCap(nextCap)}`)
  return changes
}

function joinEs(list) {
  return list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} y ${list[list.length - 1]}`
}

/**
 * @param req     la request (si no viene de un agente, no hace nada)
 * @param before  la config del bot antes de guardar (null si no existía)
 * @param after   la config guardada
 */
async function notifyAgentBotChange(req, before, after) {
  const agentId = requestAgentId(req)
  if (agentId === null) return
  try {
    const changes = describeChanges(before, after)
    if (!changes.length) return
    const workspaceId = req.workspace.id
    const projectId = req.waScope?.projectId ?? null
    const [token, project, scopeIds] = await Promise.all([
      prisma.mcpToken.findUnique({ where: { id: agentId }, select: { label: true } }),
      projectId ? prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null,
      scopeRecipientIds(workspaceId, projectId),
    ])
    const candidates = [...new Set([...scopeIds, req.user.userId])]
    const active = await prisma.workspaceMember.findMany({
      where: { workspaceId, userId: { in: candidates }, active: true },
      select: { userId: true },
    })
    const userIds = active.map(m => m.userId)
    if (!userIds.length) return

    const agent = requestAgentName(req) || token?.label || 'sin nombre'
    const where = project?.name ? ` de ${project.name}` : ' de Ventas'
    // Sin actor (un agente no es un User): el mensaje se lee solo.
    const message = `El agente ${agent} ${joinEs(changes)} en el WhatsApp${where}`

    await prisma.notification.createMany({
      data: userIds.map(userId => ({
        userId, actorId: null, workspaceId, projectId, type: 'WHATSAPP_BOT_CHANGED', message,
      })),
    })
    for (const userId of userIds) {
      emitTo(`user:${userId}`, 'notification:new', { type: 'WHATSAPP_BOT_CHANGED', projectId })
    }
  } catch (err) {
    console.error('[WhatsApp Bot] no se pudo avisar el cambio de un agente:', err.message)
  }
}

module.exports = { notifyAgentBotChange, describeChanges }
