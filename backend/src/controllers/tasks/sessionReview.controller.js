const prisma = require('../../lib/prisma')
const { SESSION_CAP_MINUTES } = require('../../lib/timeMetrics')

/**
 * Aviso de sesión que quedó corriendo (Fase 5, idea del dueño). Si una sesión de
 * trabajo la cerró el sistema (el cron de medianoche pausa todo lo que está en
 * curso) o duró más que el tope de 10 h, su fin no es confiable: la persona se
 * olvidó de pausar. Al volver a entrar, la app le pregunta cuánto trabajó de
 * verdad y corrige esa sesión (o confirma que estuvo bien). Revisada, cuenta tal
 * cual y sin tope (`reviewedAt`, ver `taskMins` en lib/timeMetrics.js).
 *
 * Solo tareas humanas: lo que cierra el cron en una tarea de agente no lo revisa
 * nadie (queda con el tope).
 */
const REVIEW_WINDOW_DAYS = 7      // lo más viejo ya no se pregunta
const AUTO_CLOSED_MIN_MINUTES = 30 // una sesión cerrada sola de menos no vale la pregunta

// Inicio del mes en curso en Buenos Aires (UTC-3 fijo). Una tarea completada antes
// pertenece a un mes ya cerrado (informes mensuales del día 1): no se toca.
function currentMonthStart(now = new Date()) {
  const art = new Date(now.getTime() - 3 * 3600 * 1000)
  return new Date(Date.UTC(art.getUTCFullYear(), art.getUTCMonth(), 1, 3))
}

function ownOpenMonthTask(req) {
  return {
    userId: req.user.userId, isAgentTask: false, workDay: { workspaceId: req.workspace.id },
    OR: [{ completedAt: null }, { completedAt: { gte: currentMonthStart() } }],
  }
}

function sessionDurationMinutes(s) {
  return Math.max(0, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 60000))
}

function needsReview(s) {
  const mins = sessionDurationMinutes(s)
  return (s.autoClosed && mins >= AUTO_CLOSED_MIN_MINUTES) || mins > SESSION_CAP_MINUTES
}

// GET /api/tasks/sessions/review — sesiones propias para revisar, de la más vieja a la más nueva.
async function listSessionsToReview(req, res, next) {
  try {
    const since = new Date(Date.now() - REVIEW_WINDOW_DAYS * 24 * 3600 * 1000)
    const sessions = await prisma.taskSession.findMany({
      where: {
        reviewedAt: null,
        endedAt: { not: null, gte: since },
        task: ownOpenMonthTask(req),
      },
      include: { task: { select: { id: true, description: true, status: true, project: { select: { id: true, name: true } } } } },
      orderBy: { startedAt: 'asc' },
    })
    res.json(sessions.filter(needsReview).map(s => ({
      id: s.id, startedAt: s.startedAt, endedAt: s.endedAt, autoClosed: s.autoClosed,
      minutes: sessionDurationMinutes(s), countedMinutes: Math.min(sessionDurationMinutes(s), SESSION_CAP_MINUTES),
      task: s.task,
    })))
  } catch (err) { next(err) }
}

// PATCH /api/tasks/sessions/:sessionId/review — `{ minutes }` (lo que se trabajó de
// verdad: la sesión pasa a terminar en inicio + minutes) o `{ keep: true }` (estuvo
// bien así). Solo se puede acortar: no hay forma de saber si siguió después.
async function reviewSession(req, res, next) {
  try {
    const id = Number(req.params.sessionId)
    const session = await prisma.taskSession.findFirst({
      where: { id, task: ownOpenMonthTask(req) },
    })
    if (!session) return res.status(404).json({ error: 'Sesión no encontrada' })
    if (!session.endedAt) return res.status(400).json({ error: 'La sesión sigue abierta: pausá la tarea primero.' })

    const now = new Date()
    const { minutes, keep } = req.body || {}
    if (keep === true) {
      await prisma.taskSession.update({ where: { id }, data: { reviewedAt: now } })
      return res.json({ id, minutes: sessionDurationMinutes(session) })
    }
    const max = sessionDurationMinutes(session)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > max) {
      return res.status(400).json({ error: `Indicá los minutos trabajados, entre 0 y ${max}.` })
    }
    const endedAt = new Date(new Date(session.startedAt).getTime() + minutes * 60000)
    await prisma.taskSession.update({ where: { id }, data: { endedAt, reviewedAt: now } })
    res.json({ id, minutes })
  } catch (err) { next(err) }
}

module.exports = { listSessionsToReview, reviewSession, needsReview, currentMonthStart, REVIEW_WINDOW_DAYS }
