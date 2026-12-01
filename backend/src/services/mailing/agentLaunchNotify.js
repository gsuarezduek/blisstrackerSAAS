// Aviso en la campana cuando un AGENTE (MCP) lanza o programa una campaña de
// Mailing. Un agente lanza con el mismo permiso que una persona del equipo; lo que
// se suma es que nadie se entere tarde: el equipo del proyecto y el dueño del
// agente reciben un MAILING_LAUNCHED. Cuando lanza una persona no se avisa (ya lo
// sabe quien apretó el botón, y el equipo nunca recibió ese aviso).
//
// Best-effort: la campaña ya salió (o quedó programada) cuando esto corre, así que
// un error acá se loguea y no cambia la respuesta.
const prisma = require('../../lib/prisma')
const { emitTo } = require('../../lib/socket')
const { requestAgentName } = require('../../controllers/tasks/_shared')

const DEFAULT_TZ = 'America/Argentina/Buenos_Aires'

function fmtWhen(date, tz) {
  return new Date(date).toLocaleString('es-AR', {
    timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

/**
 * @param req  la request del agente (identidad, nombre declarado, workspace)
 * @param ctx  el de resolveCtx: { workspaceId, projectId, userId, agentId }
 * @param campaign la campaña (al menos { id, name })
 * @param opts { recipients } si salió ahora, { scheduledAt } si quedó programada
 */
async function notifyAgentLaunch(req, ctx, campaign, { recipients = null, scheduledAt = null } = {}) {
  try {
    const [token, project, team] = await Promise.all([
      prisma.mcpToken.findUnique({ where: { id: ctx.agentId }, select: { label: true } }),
      prisma.project.findUnique({ where: { id: ctx.projectId }, select: { name: true } }),
      prisma.projectMember.findMany({ where: { projectId: ctx.projectId }, select: { userId: true } }),
    ])
    // Equipo del proyecto + dueño del agente, solo integrantes activos del workspace.
    const candidates = [...new Set([...team.map(t => t.userId), ctx.userId])]
    const active = await prisma.workspaceMember.findMany({
      where: { workspaceId: ctx.workspaceId, userId: { in: candidates }, active: true },
      select: { userId: true },
    })
    const userIds = active.map(m => m.userId)
    if (!userIds.length) return

    const agent = requestAgentName(req) || token?.label || 'sin nombre'
    const where = project?.name ? ` de ${project.name}` : ''
    const tz = req.workspace?.timezone || DEFAULT_TZ
    // Sin actor (un agente no es un User): el mensaje se lee solo.
    const message = scheduledAt
      ? `El agente ${agent} programó la campaña de mailing «${campaign.name}»${where} para el ${fmtWhen(scheduledAt, tz)}`
      : `El agente ${agent} lanzó la campaña de mailing «${campaign.name}»${where}${recipients != null ? ` a ${Number(recipients).toLocaleString('es-AR')} contactos` : ''}`

    await prisma.notification.createMany({
      data: userIds.map(userId => ({
        userId, actorId: null, workspaceId: ctx.workspaceId, projectId: ctx.projectId,
        type: 'MAILING_LAUNCHED', message,
      })),
    })
    for (const userId of userIds) {
      emitTo(`user:${userId}`, 'notification:new', { type: 'MAILING_LAUNCHED', projectId: ctx.projectId })
    }
  } catch (err) {
    console.error('[mailing] no se pudo avisar el lanzamiento de un agente:', err.message)
  }
}

module.exports = { notifyAgentLaunch }
