const prisma = require('../../lib/prisma')
const { SESSIONS_SELECT } = require('../../lib/timeMetrics')
const { todayString } = require('../../utils/dates')
const { canWrite, filterVisibleTasks } = require('../../lib/projectAccess')

// ─── SEGUIMIENTO DE TAREAS ───────────────────────────────────────────────────

// Verifica que la tarea exista, sea del workspace actual y que quien la sigue pueda
// verla: cualquier tarea del workspace, salvo las de un proyecto privado, que solo ve
// su equipo o un admin/owner (ver concepto "Proyectos privados"). Seguirla le
// mandaría los avisos de su ciclo de vida y la listaría en "Seguidas".
async function findVisibleTask(req, taskId) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, workDay: { workspaceId: req.workspace.id } },
    select: { id: true, projectId: true, project: { select: { isPrivate: true } } },
  })
  if (!task) return null
  if (task.project?.isPrivate && !(await canWrite(req, task.projectId))) return null
  return task
}

async function followTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const taskId = Number(req.params.id)

    const task = await findVisibleTask(req, taskId)
    if (!task) return res.status(404).json({ error: 'Tarea no encontrada' })

    await prisma.taskFollow.upsert({
      where: { taskId_userId: { taskId, userId } },
      create: { taskId, userId, workspaceId },
      update: {},
    })
    res.json({ following: true })
  } catch (err) { next(err) }
}

async function unfollowTask(req, res, next) {
  try {
    const userId = req.user.userId
    const taskId = Number(req.params.id)
    await prisma.taskFollow.deleteMany({ where: { taskId, userId } })
    res.json({ following: false })
  } catch (err) { next(err) }
}

async function followState(req, res, next) {
  try {
    const userId = req.user.userId
    const taskId = Number(req.params.id)
    const f = await prisma.taskFollow.findUnique({
      where: { taskId_userId: { taskId, userId } },
      select: { id: true },
    })
    res.json({ following: !!f })
  } catch (err) { next(err) }
}

// Tareas que el usuario sigue (las "Seguidas" de la sección Seguimiento).
async function followed(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const today = todayString(req.workspace.timezone)

    const follows = await prisma.taskFollow.findMany({
      where: {
        userId,
        workspaceId,
        task: {
          // Excluir tareas futuras aún no materializadas
          OR: [{ scheduledFor: null }, { scheduledFor: { lte: today } }],
        },
      },
      include: {
        task: {
          include: {
            project: true,
            user: { select: { id: true, name: true, avatar: true } },
            _count: { select: { comments: true } },
            sessions: SESSIONS_SELECT,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    // Si después de seguirla el proyecto pasó a privado (o la sacaron del equipo),
    // la tarea deja de listarse: el seguimiento no es una puerta lateral.
    const [visible] = await filterVisibleTasks(req, [follows.map(f => f.task)])
    res.json(visible)
  } catch (err) { next(err) }
}

// Deja de seguir en bulk (espejo de dismissDelegated para la pestaña Seguidas).
async function unfollowAll(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const { status } = req.query  // opcional: filtra por estado

    const where = { userId, workspaceId }
    if (status) where.task = { status }

    const { count } = await prisma.taskFollow.deleteMany({ where })
    res.json({ unfollowed: count })
  } catch (err) { next(err) }
}

module.exports = { followTask, unfollowTask, unfollowAll, followState, followed }
