const prisma = require('../lib/prisma')
const { INFO_TYPES, bucketOf, isUrgent, pendingActionWhere } = require('../lib/notificationCatalog')

const PENDING_LIMIT = 200
const SEEN_LIMIT    = 40
const INFO_LIMIT    = 60

const listInclude = userId => ({
  actor:   { select: { id: true, name: true, avatar: true } },
  project: { select: { id: true, name: true } },
  channel: { select: { slug: true } },
  contentPiece: { select: { id: true, title: true, projectId: true } },
  calendarEvent: { select: { id: true, date: true } },
  task: {
    select: {
      status: true, isAgentTask: true, userId: true, createdById: true,
      followers: { where: { userId }, select: { id: true } },
    },
  },
})

/**
 * GET /api/notifications — array, de la más nueva a la más vieja. Cada una trae
 * `bucket` ('action' | 'info') y `urgent`, según lib/notificationCatalog.js.
 *
 * Son tres consultas con su propio límite a propósito: con un solo `take`, un día de
 * muchos avisos informativos dejaba afuera los que esperaban algo de la persona.
 */
async function list(req, res, next) {
  try {
    const userId = req.user.userId
    const base = { userId, workspaceId: req.workspace.id }
    const query = (where, take) => prisma.notification.findMany({
      where: { ...base, ...where }, include: listInclude(userId), orderBy: { createdAt: 'desc' }, take,
    })

    const groups = await Promise.all([
      query(pendingActionWhere(), PENDING_LIMIT),
      query({ read: true, type: { notIn: INFO_TYPES } }, SEEN_LIMIT),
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

    const items = groups.flat()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(({ task, ...n }) => ({
        ...n,
        bucket: bucketOf(n.type),
        urgent: isUrgent(n, task, userId),
        ...(n.type === 'COMPLETED' ? { relation: task?.createdById === userId ? 'delegated' : 'followed' } : {}),
      }))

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
const VALID_TYPES = ['COMPLETED', 'STARTED', 'BLOCKED', 'UNBLOCKED', 'ADDED_TO_PROJECT', 'TASK_COMMENT', 'TASK_MENTION', 'VACATION_REQUEST', 'VACATION_REVIEWED', 'LEAD_ASSIGNED', 'LEAD_CREATED', 'GAME_LAUNCHED', 'CHAT_MENTION', 'CONTENT_MENTION', 'CONTENT_CLIENT_COMMENT', 'CONTENT_APPROVED', 'CONTENT_CHANGES_REQUESTED', 'PORTAL_CLIENT_LOGIN', 'WHATSAPP_MESSAGE', 'BENEFIT_REQUEST', 'BENEFIT_REVIEWED', 'LEGAJO_UPDATED', 'LEGAJO_REQUESTED', 'WHATSAPP_CONNECTION', 'CALENDAR_CONNECTION', 'YOUTUBE_DATA', 'MAILING_LAUNCHED', 'TASK_DUE', 'TASK_DUE_CHANGED', 'CONTENT_RETENTION', 'WHATSAPP_APP_INACTIVE', 'WHATSAPP_BOT_CAP', 'WHATSAPP_BOT_CHANGED', 'FINANCE_EXPORT']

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

module.exports = { list, markAllRead, markRead }
