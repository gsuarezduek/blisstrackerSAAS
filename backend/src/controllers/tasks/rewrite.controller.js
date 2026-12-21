// Coach GTD: sugerencias para reformular tareas vagas (TaskRewriteSuggestion, ver
// lib/taskRewrite.js). Las genera el insight diario; acá se listan y se resuelven.
// Son de la persona a la que se le sugirió y solo mientras la tarea siga siendo suya.
const prisma = require('../../lib/prisma')
const { taskInclude } = require('./_shared')

const OPEN_STATUSES = ['PENDING', 'IN_PROGRESS', 'PAUSED', 'BLOCKED']

// GET /tasks/rewrite-suggestions → [{ id, taskId, original, suggestion }]
// Solo las pendientes de tareas abiertas que la persona no renombró a mano después
// (si la descripción ya no es la que se reformuló, la sugerencia no aplica).
async function listRewriteSuggestions(req, res, next) {
  try {
    const userId = req.user.userId
    const rows = await prisma.taskRewriteSuggestion.findMany({
      where: {
        userId,
        workspaceId: req.workspace.id,
        status: 'pending',
        task: { userId, status: { in: OPEN_STATUSES } },
      },
      select: { id: true, taskId: true, original: true, suggestion: true, task: { select: { description: true } } },
      orderBy: { createdAt: 'asc' },
    })
    res.json(rows.filter(r => r.task.description === r.original).map(({ task, ...r }) => r))
  } catch (err) { next(err) }
}

async function findOwnPending(req) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) return null
  return prisma.taskRewriteSuggestion.findFirst({
    where: { id, userId: req.user.userId, workspaceId: req.workspace.id, status: 'pending' },
    include: { task: { select: { id: true, userId: true, status: true, description: true } } },
  })
}

// POST /tasks/rewrite-suggestions/:id/apply → { task } con la descripción sugerida.
// Renombra solo esta tarea (en una recurrente, solo esta ocurrencia: la serie se edita
// con "Esta y todas las siguientes" desde el detalle).
async function applyRewriteSuggestion(req, res, next) {
  try {
    const s = await findOwnPending(req)
    if (!s || s.task.userId !== req.user.userId) return res.status(404).json({ error: 'Sugerencia no encontrada' })
    if (!OPEN_STATUSES.includes(s.task.status)) return res.status(409).json({ error: 'La tarea ya está completada' })
    if (s.task.description !== s.original) return res.status(409).json({ error: 'La tarea cambió desde que se hizo la sugerencia' })

    const [task] = await prisma.$transaction([
      prisma.task.update({ where: { id: s.taskId }, data: { description: s.suggestion }, include: taskInclude }),
      prisma.taskRewriteSuggestion.update({ where: { id: s.id }, data: { status: 'applied', resolvedAt: new Date() } }),
    ])
    res.json({ task })
  } catch (err) { next(err) }
}

// POST /tasks/rewrite-suggestions/:id/dismiss → "Está bien así". La tarea no se vuelve
// a marcar (taskId es único en la tabla).
async function dismissRewriteSuggestion(req, res, next) {
  try {
    const s = await findOwnPending(req)
    if (!s) return res.status(404).json({ error: 'Sugerencia no encontrada' })
    await prisma.taskRewriteSuggestion.update({ where: { id: s.id }, data: { status: 'dismissed', resolvedAt: new Date() } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { listRewriteSuggestions, applyRewriteSuggestion, dismissRewriteSuggestion }
