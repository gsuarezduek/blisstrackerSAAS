const prisma = require('../../lib/prisma')
const { todayString } = require('../../utils/dates')
const { taskInclude, handleActiveTaskConflict, requestAgentId } = require('./_shared')
const { getOrCreateWorkDay } = require('../../lib/workDay')
const { isAdmin } = require('../../lib/projectAccess')
const { parseDueDateInput, notifyDueChange } = require('../../lib/taskDueDate')

async function starTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)

    const task = await prisma.task.findFirst({ where: { id, workDay: { workspaceId } }, include: { workDay: true } })
    if (!task || task.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })

    const currentLevel = task.starred || 0
    const nextLevel = (currentLevel + 1) % 4

    if (nextLevel === 1) {
      const starredCount = await prisma.task.count({
        where: { userId, starred: { gt: 0 }, status: { not: 'COMPLETED' }, workDay: { workspaceId } },
      })
      if (starredCount >= 3) {
        return res.status(409).json({ error: 'Máximo 3 tareas destacadas. Quitá una primero.' })
      }
    }

    const data = { starred: nextLevel }

    // Una tarea destacada se mantiene en el foco aunque se arrastre de días anteriores (no cae al
    // backlog mientras tenga estrella). Al quitarle la estrella (volver a 0), si era una pendiente
    // arrastrada de un día previo, se re-aloja en la jornada de hoy para que quede como pendiente
    // del día. Recién cuando pase un día sin completarla volverá a arrastrarse como pendiente → backlog.
    if (nextLevel === 0 && task.status === 'PENDING' && !task.isBacklog) {
      const date = todayString(req.workspace.timezone)
      if (task.workDay && task.workDay.date < date) {
        const workDay = await getOrCreateWorkDay(prisma, { userId, workspaceId, date })
        if (workDay) data.workDayId = workDay.id
      }
    }

    const updated = await prisma.task.update({
      where: { id },
      data,
      include: taskInclude,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

async function addToToday(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const taskId = Number(req.params.id)

    const task = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } }, include: { workDay: true } })
    if (!task || task.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (task.status === 'COMPLETED') return res.status(400).json({ error: 'No podés mover al día una tarea completada.' })

    const date = todayString(tz)
    if (task.workDay.date === date && !task.isBacklog) {
      return res.status(400).json({ error: 'La tarea ya está en el día de hoy.' })
    }

    if (task.status === 'IN_PROGRESS' && !task.isAgentTask) {
      const otherActive = await prisma.task.findFirst({
        where: { userId, status: 'IN_PROGRESS', isAgentTask: false, id: { not: taskId } },
      })
      if (otherActive) throw Object.assign(
        new Error('Ya tenés una tarea en curso. Pausala o completala primero.'),
        { status: 409 }
      )
    }

    const workDay = await getOrCreateWorkDay(prisma, { userId, workspaceId, date })

    if (!workDay) {
      return res.status(500).json({ error: 'No se pudo obtener la jornada laboral. Recargá la página.' })
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: { isBacklog: false, workDayId: workDay.id },
      include: taskInclude,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(handleActiveTaskConflict(err))
  }
}

// Adelantar una tarea futura (scheduledFor en el futuro) a hoy: la engancha al workday de
// hoy, limpia scheduledFor y la saca del backlog. Pasa a ser una tarea normal del día.
async function bringToToday(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const taskId = Number(req.params.id)

    const task = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } } })
    if (!task || task.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (!task.scheduledFor) return res.status(400).json({ error: 'La tarea no es futura.' })

    const date = todayString(tz)
    const workDay = await getOrCreateWorkDay(prisma, { userId, workspaceId, date })
    if (!workDay) return res.status(500).json({ error: 'No se pudo obtener la jornada laboral. Recargá la página.' })

    const updated = await prisma.task.update({
      where: { id: taskId },
      data:  { scheduledFor: null, isBacklog: false, workDayId: workDay.id },
      include: taskInclude,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

// Programar para otro día — PATCH /tasks/:id/schedule { date: 'YYYY-MM-DD' }.
// Convierte una tarea que ya está en el día (o en el Backlog, o arrastrada) en una tarea
// futura: le pone `scheduledFor` y desaparece de todas las listas hasta esa fecha, cuando
// `activateDueTasks` la engancha a la jornada de ese día. Es la contracara de
// bringToToday. También sirve para cambiar la fecha de una que ya era futura.
// - Solo el responsable, como las otras acciones de organizar el propio día.
// - Pendiente o pausada. En curso hay que pausarla antes (seguiría el cronómetro andando
//   escondida); bloqueada espera a otra persona y esconderla le borra el aviso; completada
//   ya terminó. Una pausada conserva su tiempo: el tramo escondido suma a pausedMinutes
//   al retomarla, como cualquier pausa.
// - Recurrentes no: su fecha la manda la serie (y @@unique([recurrenceId, scheduledFor])
//   chocaría con la próxima ocurrencia).
// - Las tareas "reserva" de una reunión tampoco: su día es el de la reunión.
// - Sale del Backlog y pierde la estrella: una destacada escondida ocuparía uno de los 3
//   lugares del Foco del día sin verse.
// - La fecha límite no puede quedar antes del día en que aparece (lib/taskDueDate.js).
async function scheduleTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const taskId = Number(req.params.id)
    const { date } = req.body || {}

    const task = await prisma.task.findFirst({
      where: { id: taskId, workDay: { workspaceId } },
      include: {
        calendarEventParticipant: { select: { id: true } },
        meetingParticipant:       { select: { id: true } },
        eosMeetingParticipant:    { select: { id: true } },
      },
    })
    if (!task || task.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })

    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Fecha inválida (formato YYYY-MM-DD)' })
    }
    const today = todayString(tz)
    if (date <= today) return res.status(400).json({ error: 'Elegí un día posterior a hoy.' })

    if (task.status === 'IN_PROGRESS') return res.status(400).json({ error: 'La tarea está en curso: pausala antes de programarla para otro día.' })
    if (task.status === 'BLOCKED') return res.status(400).json({ error: 'Una tarea bloqueada no se puede programar para otro día: primero desbloqueala.' })
    if (task.status === 'COMPLETED') return res.status(400).json({ error: 'La tarea ya está completada.' })
    if (task.recurrenceId) return res.status(400).json({ error: 'Una tarea recurrente sigue las fechas de su serie.' })
    if (task.calendarEventParticipant || task.meetingParticipant || task.eosMeetingParticipant) {
      return res.status(400).json({ error: 'Esta tarea es de una reunión: su día es el de la reunión.' })
    }
    if (task.dueDate && task.dueDate < date) {
      return res.status(400).json({ error: `La fecha límite (${task.dueDate}) es anterior a ese día. Cambiala primero.` })
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data:  { scheduledFor: date, isBacklog: false, starred: 0 },
      include: taskInclude,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

// Fecha límite (Task.dueDate) — PATCH /tasks/:id/due-date { dueDate: 'YYYY-MM-DD' | null }.
// Endpoint propio, aparte de PATCH /tasks/:id, porque lo puede tocar MÁS gente que la
// edición general: además del responsable y admin/owner, quien delegó la tarea
// (createdById) — fijar o renegociar el plazo es justamente lo que hacen las dos partes
// de una tarea delegada, y quien la creó no puede editar el resto (descripción,
// proyecto). Avisa a la otra parte (lib/taskDueDate.js#notifyDueChange).
// Vía MCP, como en editTask, un agente solo toca tareas de su dueño.
async function setDueDate(req, res, next) {
  try {
    const requesterId = req.user.userId
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const taskId = Number(req.params.id)

    const task = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } } })
    if (!task) return res.status(404).json({ error: 'Tarea no encontrada' })
    const viaAgent = requestAgentId(req) !== null
    const allowed = viaAgent
      ? task.userId === requesterId
      : (task.userId === requesterId || task.createdById === requesterId || isAdmin(req))
    if (!allowed) return res.status(403).json({ error: 'Solo el responsable, quien delegó la tarea o un admin pueden cambiar su fecha límite' })
    if (task.status === 'COMPLETED') return res.status(409).json({ error: 'No se puede cambiar la fecha límite de una tarea completada' })

    if (req.body.dueDate === undefined) return res.status(400).json({ error: 'Falta dueDate (YYYY-MM-DD, o null para quitarla)' })
    const today = todayString(tz)
    const parsed = parseDueDateInput(req.body.dueDate, { today, scheduledFor: task.scheduledFor, current: task.dueDate })
    if (parsed.error) return res.status(400).json({ error: parsed.error })

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: { dueDate: parsed.value },
      include: taskInclude,
    })
    await notifyDueChange(prisma, {
      task, prev: task.dueDate, next: parsed.value,
      actorId: requesterId, actorName: req.user.name, workspaceId, today,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

async function moveToBacklog(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const taskId = Number(req.params.id)

    const task = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } } })
    if (!task || task.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (task.status !== 'PENDING') return res.status(400).json({ error: 'Solo las tareas pendientes pueden ir al Backlog. Una tarea pausada o bloqueada ya está empezada.' })

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: { isBacklog: true },
      include: taskInclude,
    })
    res.json(updated)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

module.exports = { starTask, addToToday, bringToToday, scheduleTask, moveToBacklog, setDueDate }
