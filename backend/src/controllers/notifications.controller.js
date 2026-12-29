const prisma = require('../lib/prisma')
const { todayString } = require('../utils/dates')
const { hasModuleAccess } = require('../lib/moduleAccess')
const { isAdmin } = require('../lib/projectAccess')
const { leaveReviewContext } = require('../lib/leaveReviewContext')
const {
  INFO_TYPES, bucketOf, isUrgent, pendingActionWhere, closedWhere, actionOf, selfCloses,
} = require('../lib/notificationCatalog')

const PENDING_LIMIT = 200
const SEEN_LIMIT    = 40
const INFO_LIMIT    = 60
const EXCERPT_MAX   = 280

const listInclude = userId => ({
  actor:   { select: { id: true, name: true, avatar: true } },
  project: { select: { id: true, name: true, isPrivate: true, members: { where: { userId }, select: { userId: true } } } },
  channel: { select: { slug: true } },
  contentPiece: { select: { id: true, title: true, projectId: true } },
  calendarEvent: { select: { id: true, date: true, recurrenceId: true } },
  taskComment: { select: { content: true } },
  vacationRequest: true,
  benefitRequest: true,
  task: {
    select: {
      description: true, status: true, isAgentTask: true, userId: true, createdById: true,
      followers: { where: { userId }, select: { id: true } },
    },
  },
})

// El texto del comentario. Quien salió del equipo de un proyecto privado ya no puede leer
// sus tareas, así que tampoco lo que se comenta en ellas.
function excerptOf(n, admin) {
  const text = n.taskComment?.content?.trim()
  if (!text || (n.project?.isPrivate && !admin && n.project.members.length === 0)) return null
  return text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 1).trimEnd()}…` : text
}

/**
 * GET /api/notifications — array, de la más nueva a la más vieja. Cada una trae, según
 * lib/notificationCatalog.js:
 *   - `bucket` ('action' | 'info') y `urgent`
 *   - `action`: qué se puede resolver desde el panel (null = solo se abre)
 *   - `selfCloses`: se cierra sola al resolverse, así que abrirla no la marca leída
 * y además `taskTitle` (para agrupar), `excerpt` (el comentario) y `review` (contexto para
 * aprobar una solicitud). Las que ya se resolvieron vienen con `read: true`.
 *
 * Son tres consultas con su propio límite a propósito: con un solo `take`, un día de
 * muchos avisos informativos dejaba afuera los que esperaban algo de la persona.
 */
async function list(req, res, next) {
  try {
    const userId = req.user.userId
    const admin = isAdmin(req)
    const ctx = { userId, workspaceId: req.workspace.id, today: todayString(req.workspace.timezone) }
    const base = { userId, workspaceId: req.workspace.id }
    const query = (where, take) => prisma.notification.findMany({
      where: { ...base, ...where }, include: listInclude(userId), orderBy: { createdAt: 'desc' }, take,
    })

    const [pending, seen, info] = await Promise.all([
      query(pendingActionWhere(ctx), PENDING_LIMIT),
      query({ type: { notIn: INFO_TYPES }, OR: [{ read: true }, closedWhere(ctx)] }, SEEN_LIMIT),
      // Una completada solo interesa si la persona la delegó o la sigue. Hoy ya no se
      // crean otras, pero quedan las anteriores a ese cambio.
      query({
        type: { in: INFO_TYPES },
        OR: [
          { type: { not: 'COMPLETED' } },
          { task: { createdById: userId } },
          { task: { followers: { some: { userId } } } },
        ],
      }, INFO_LIMIT),
    ])

    const canReviewLeave = hasModuleAccess(req, 'rrhh')
    const actions = new Map(pending.map(n => [n.id, actionOf(n, n.task, userId, { canReviewLeave })]))
    const requestsOf = (action, key) => pending.filter(n => actions.get(n.id) === action).map(n => n[key])
    const context = await leaveReviewContext(
      req.workspace, requestsOf('leave', 'vacationRequest'), requestsOf('benefit', 'benefitRequest'),
    )

    const closed = seen.map(n => ({ ...n, read: true }))
    const items = [...pending, ...closed, ...info]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(n => {
        const { task, taskComment, vacationRequest, benefitRequest, project, ...rest } = n
        const action = actions.get(n.id) || null
        const review = action === 'leave' ? context.leave.get(n.vacationRequestId)
          : action === 'benefit' ? context.benefit.get(n.benefitRequestId) : null
        return {
          ...rest,
          project: project ? { id: project.id, name: project.name } : project,
          bucket: bucketOf(n.type),
          urgent: !n.read && isUrgent(n, task, userId),
          action,
          selfCloses: selfCloses(n, task, userId),
          taskTitle: task?.description ?? null,
          excerpt: excerptOf(n, admin),
          ...(review ? { review } : {}),
          ...(n.type === 'COMPLETED' ? { relation: task?.createdById === userId ? 'delegated' : 'followed' } : {}),
        }
      })

    res.json(items)
  } catch (err) { next(err) }
}

async function markAllRead(req, res, next) {
  try {
    await prisma.notification.updateMany({
      where: { userId: req.user.userId, workspaceId: req.workspace.id, read: false },
      data:  { read: true },
    })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// Marca como leídas notificaciones puntuales. Acepta `ids` (preferido — el
// panel marca lo que la persona abrió o tildó) o `types` (lo usan Juegos y la app mobile).
const VALID_TYPES = ['COMPLETED', 'STARTED', 'BLOCKED', 'UNBLOCKED', 'ADDED_TO_PROJECT', 'TASK_COMMENT', 'TASK_MENTION', 'VACATION_REQUEST', 'VACATION_REVIEWED', 'LEAD_ASSIGNED', 'LEAD_CREATED', 'GAME_LAUNCHED', 'CHAT_MENTION', 'CONTENT_MENTION', 'CONTENT_CLIENT_COMMENT', 'CONTENT_APPROVED', 'CONTENT_CHANGES_REQUESTED', 'PORTAL_CLIENT_LOGIN', 'WHATSAPP_MESSAGE', 'BENEFIT_REQUEST', 'BENEFIT_REVIEWED', 'LEGAJO_UPDATED', 'LEGAJO_REQUESTED', 'WHATSAPP_CONNECTION', 'CALENDAR_CONNECTION', 'YOUTUBE_DATA', 'MAILING_LAUNCHED', 'TASK_DUE', 'TASK_DUE_CHANGED', 'CONTENT_RETENTION', 'WHATSAPP_APP_INACTIVE', 'WHATSAPP_BOT_CAP', 'WHATSAPP_BOT_CHANGED', 'FINANCE_EXPORT', 'PROPOSAL_CLOSING', 'PROPOSAL_CLOSED']

async function markRead(req, res, next) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Number.isInteger) : []
    const types = Array.isArray(req.body?.types) ? req.body.types.filter(t => VALID_TYPES.includes(t)) : []
    const where = { userId: req.user.userId, workspaceId: req.workspace.id, read: false }
    if (ids.length) where.id = { in: ids }
    else if (types.length) where.type = { in: types }
    else return res.status(400).json({ error: 'Falta ids o types' })
    await prisma.notification.updateMany({ where, data: { read: true } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

/** POST /api/notifications/unread { ids } — el "Deshacer" del panel. */
async function markUnread(req, res, next) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Number.isInteger) : []
    if (ids.length === 0) return res.status(400).json({ error: 'Falta ids' })
    await prisma.notification.updateMany({
      where: { userId: req.user.userId, workspaceId: req.workspace.id, id: { in: ids } },
      data:  { read: false },
    })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { list, markAllRead, markRead, markUnread }
