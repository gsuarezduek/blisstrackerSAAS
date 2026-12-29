const prisma = require('../../lib/prisma')
const { todayString } = require('../../utils/dates')
const {
  buildRecurrenceParams, firstScheduledDate, spawnInstance,
} = require('../../services/recurrence.service')
const { isAdmin, canWrite, privateTaskError } = require('../../lib/projectAccess')
const { resolveMentions } = require('../../lib/mentions')
const { emitTo } = require('../../lib/socket')
const { closeNotifications } = require('../../lib/notificationEmitter')
const { nextOnTaskDone } = require('../../lib/contentCatalog')
const { maybeAutoFinishMeeting } = require('../../lib/projectMeetingLifecycle')
const { loadEvent } = require('../../lib/calendarEvents')
const { startMeetingCore } = require('../calendar.controller')
const { completionData } = require('../../lib/taskClose')
const { statusSideEffects, logEvent, emitPieceUpdated } = require('../content/_shared')
const { taskInclude, assertNoActiveTask, handleActiveTaskConflict, requestAgentId, requestAgentName, assertOwnAgent } = require('./_shared')
const { parseChecklistInput, checklistCreateData } = require('../../lib/taskChecklist')
const { formatAgentName } = require('../../lib/agentTasks')
const { getOrCreateWorkDay, rehomeToTodayData } = require('../../lib/workDay')
const { sendPushToUser } = require('../../services/pushNotification.service')
const { notifyAgentOfNewsInBackground } = require('../../services/agentNotify.service')
const { parseDueDateInput, notifyDueChange } = require('../../lib/taskDueDate')
const proposalFollowup = require('../../services/proposalFollowup.service')

// Resuelve @menciones de un texto contra los miembros activos del workspace (cualquiera
// puede ser mencionado en una tarea, sea o no su responsable — la etiqueta de proyecto/
// equipo no es una barrera, ver "Project access model" en CLAUDE.md) y devuelve el Set
// de userIds a notificar.
// `project` opcional: si es privado (ver concepto "Proyectos privados"), el pool de
// mencionables se acota al equipo del proyecto + admin/owner — mencionar a alguien
// de afuera notificaría/linkearía a una tarea que esa persona no puede abrir.
async function resolveTaskMentions(text, workspaceId, authorId, project = null) {
  if (!text.includes('@')) return new Set()
  return resolveMentions(text, await mentionableUsers(workspaceId, project), authorId)
}

// Pool de mencionables de una tarea (lo usan create y editTask).
async function mentionableUsers(workspaceId, project = null) {
  let where = { workspaceId, active: true }
  if (project?.isPrivate) {
    const teamRows = await prisma.projectMember.findMany({ where: { projectId: project.id }, select: { userId: true } })
    where = { workspaceId, active: true, OR: [{ role: { in: ['admin', 'owner'] } }, { userId: { in: teamRows.map(m => m.userId) } }] }
  }
  const wsMembers = await prisma.workspaceMember.findMany({
    where,
    include: { user: { select: { id: true, name: true } } },
  })
  return wsMembers.map(m => m.user)
}

// Destinatarios de una notificación sobre el ciclo de vida de una tarea (bloquear,
// desbloquear): miembros del proyecto + seguidores (TaskFollow) + quien la
// delegó (createdById), aunque no sea miembro del proyecto. Sin duplicar, sin el actor.
async function taskLifecycleRecipients(task, actorId) {
  const members = await prisma.projectMember.findMany({
    where: { projectId: task.projectId, userId: { not: actorId } },
    select: { userId: true },
  })
  const recipients = new Set(members.map(m => m.userId))
  const followers = await prisma.taskFollow.findMany({
    where: { taskId: task.id, userId: { not: actorId } },
    select: { userId: true },
  })
  for (const f of followers) recipients.add(f.userId)
  if (task.createdById && task.createdById !== actorId) recipients.add(task.createdById)
  return recipients
}

// Destinatarios de "empezó" y "completó": solo quienes la siguen (TaskFollow) y quien la
// delegó — no todo el equipo del proyecto, que llenaría las notificaciones con cada tarea
// que alguien arranca o cierra (para eso está Actividad). Sin duplicar, sin el actor.
async function taskProgressRecipients(task, actorId) {
  const followers = await prisma.taskFollow.findMany({
    where: { taskId: task.id, userId: { not: actorId } },
    select: { userId: true },
  })
  const recipients = new Set(followers.map(f => f.userId))
  if (task.createdById && task.createdById !== actorId) recipients.add(task.createdById)
  return recipients
}

// Si la tarea viene de "Enviar al dashboard" de una pieza de Contenido (ver
// `taskInclude.contentPiece`), reemite la pieza actualizada por socket cada vez
// que la tarea cambia de estado — así la Tabla/Kanban/Calendario/detalle de
// Contenido reflejan en vivo "alguien está trabajando en esto ahora"
// (piece.task.status === 'IN_PROGRESS') sin que nadie tenga que refrescar.
// Best-effort: nunca debe romper la acción real sobre la tarea.
async function notifyContentPieceTaskChange(task, workspaceId) {
  if (!task.contentPiece) return
  try {
    emitPieceUpdated(workspaceId, task.projectId, task.contentPiece.id)
  } catch (err) { console.error('[contenido] notifyContentPieceTaskChange error:', err.message) }
}

// Tarea de agente movida vía MCP por un agente que declaró su nombre (`agentName`):
// queda registrado como quien la está haciendo. Varios agentes pueden compartir un
// token; el nombre los distingue. Sin nombre declarado no se toca.
function executorNameData(row, req) {
  const name = row.isAgentTask ? requestAgentName(req) : null
  return name ? { agentName: name } : {}
}

async function create(req, res, next) {
  try {
    const requesterId = req.user.userId
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const { description, projectId, targetUserId } = req.body
    if (!description || !projectId) {
      return res.status(400).json({ error: 'Descripción y proyecto requeridos' })
    }

    const project = await prisma.project.findFirst({ where: { id: Number(projectId), workspaceId, active: true } })
    if (!project) return res.status(400).json({ error: 'Proyecto inválido' })

    const userId = targetUserId ? Number(targetUserId) : requesterId
    const today = todayString(tz)

    // ── Validación de opciones de tarea futura / recurrente ──────────────────
    const isYMD = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    const recurrence = req.body.recurrence || null
    // Subtareas opcionales al crear (campo "una por línea" del AddTaskModal). En una
    // recurrencia se guardan como plantilla y spawnInstance las copia a cada ocurrencia.
    const checklistTexts = parseChecklistInput(req.body.checklist)
    let scheduledFor = req.body.scheduledFor || null

    if (scheduledFor && !isYMD(scheduledFor)) {
      return res.status(400).json({ error: 'Fecha inválida (formato YYYY-MM-DD)' })
    }
    // Una fecha futura igual o anterior a hoy es una tarea normal.
    if (scheduledFor && scheduledFor <= today) scheduledFor = null

    // Fecha límite real (lib/taskDueDate.js). En una recurrente todavía no: el
    // vencimiento por ocurrencia ("vence N días después de aparecer") es otra feature.
    const due = parseDueDateInput(req.body.dueDate, { today, scheduledFor })
    if (due.error) return res.status(400).json({ error: due.error })
    const dueDate = due.skip ? null : due.value
    if (dueDate && req.body.recurrence) {
      return res.status(400).json({ error: 'Una tarea recurrente todavía no puede tener fecha límite' })
    }

    // Bloqueo horario opcional en el Calendario (ver Task.scheduledTime en
    // schema.prisma) — aplica igual a tareas normales, futuras y recurrentes.
    let scheduledTime = req.body.scheduledTime || null
    let scheduledDurationMins = null
    if (scheduledTime) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduledTime)) {
        return res.status(400).json({ error: 'Hora inválida (formato HH:MM)' })
      }
      if (req.body.scheduledDurationMins != null) {
        const dur = Number(req.body.scheduledDurationMins)
        if (!Number.isInteger(dur) || dur < 5 || dur > 8 * 60) {
          return res.status(400).json({ error: 'Duración inválida' })
        }
        scheduledDurationMins = dur
      }
    }

    if (recurrence) {
      const FREQ = ['daily', 'weekly', 'monthly', 'annual']
      if (!FREQ.includes(recurrence.frequency)) {
        return res.status(400).json({ error: 'Tipo de recurrencia inválido' })
      }
      if (recurrence.endDate && !isYMD(recurrence.endDate)) {
        return res.status(400).json({ error: 'Fecha de finalización inválida' })
      }
      if (recurrence.endDate && recurrence.endDate < today) {
        return res.status(400).json({ error: 'La fecha de finalización no puede ser anterior a hoy' })
      }
      // Día del mes elegido desde el calendario (monthly/annual)
      if ((recurrence.frequency === 'monthly' || recurrence.frequency === 'annual') && recurrence.dayOfMonth != null) {
        const dom = Number(recurrence.dayOfMonth)
        if (!Number.isInteger(dom) || dom < 1 || dom > 31) {
          return res.status(400).json({ error: 'Día del mes inválido (1-31)' })
        }
      }
      // Mes elegido desde el calendario (annual)
      if (recurrence.frequency === 'annual' && recurrence.month != null) {
        const mo = Number(recurrence.month)
        if (!Number.isInteger(mo) || mo < 1 || mo > 12) {
          return res.status(400).json({ error: 'Mes inválido (1-12)' })
        }
      }
    }

    if (userId !== requesterId) {
      // El equipo del proyecto (ProjectMember) es solo una etiqueta de "trabajan
      // principalmente acá": cualquier integrante del workspace puede aportar o
      // recibir tareas en cualquier proyecto sin pasar a formar parte del equipo.
      // Única validación: el destinatario debe ser un miembro activo del workspace.
      const targetMember = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
      })
      if (!targetMember || !targetMember.active) {
        return res.status(400).json({ error: 'El usuario no pertenece a este workspace' })
      }
    }

    // Excepción — proyecto privado (ver concepto "Proyectos privados"): ahí SÍ es una
    // barrera. Ni crear ni recibir una tarea sin ser del equipo o admin/owner (si no,
    // el destinatario vería en su dashboard una tarea de un proyecto al que no puede
    // entrar, o alguien de afuera podría crear tareas "a ciegas" en un proyecto cuyo
    // contenido no puede ver).
    // Criterio único en lib/projectAccess.js (privateTaskError).
    const privateErr = await privateTaskError(req, project, userId)
    if (privateErr) return res.status(privateErr.status).json({ error: privateErr.error, code: privateErr.code })

    // ── Agentes IA ───────────────────────────────────────────────────────────
    // createdByAgentId: lo setea solo el backend si la request viene por MCP.
    // executor:'agent' = la tarea la EJECUTA un agente (no ocupa el lugar de "1 en
    // curso" de la persona). Un agente solo trabaja para su dueño: no se puede
    // combinar con asignarle la tarea a otra persona. agentId: el agente de la
    // request (MCP), o uno elegido de los propios (UI); null = cualquiera de mis agentes.
    const createdByAgentId = requestAgentId(req)
    const isAgentTask = req.body.executor === 'agent'
    if (req.body.executor != null && !['agent', 'user'].includes(req.body.executor)) {
      return res.status(400).json({ error: "executor inválido ('agent' | 'user')" })
    }
    let agentId = null
    if (isAgentTask) {
      if (userId !== requesterId) {
        return res.status(400).json({ error: 'Una tarea para un agente solo puede ser de su dueño: no se puede asignar a otra persona' })
      }
      agentId = req.body.agentId != null
        ? await assertOwnAgent(req.body.agentId, requesterId, workspaceId)
        : createdByAgentId
    }
    // Nombres declarados por el agente (ver requestAgentName): quién la creó y, si la
    // ejecuta ese mismo agente, quién la hace.
    const declaredName = requestAgentName(req)
    const agentFields = {
      isAgentTask, agentId, createdByAgentId,
      createdByAgentName: declaredName,
      agentName: isAgentTask && agentId != null && agentId === createdByAgentId ? declaredName : null,
    }

    const wdKey = { userId_workspaceId_date: { userId, workspaceId, date: today } }
    let workDay = await prisma.workDay.findUnique({ where: wdKey })
    if (!workDay) {
      try {
        workDay = await prisma.workDay.create({ data: { userId, workspaceId, date: today } })
      } catch (createErr) {
        if (createErr.code === 'P2002') {
          workDay = await prisma.workDay.findUnique({ where: wdKey })
        } else {
          throw createErr
        }
      }
    }

    if (!workDay) {
      return res.status(500).json({ error: 'No se pudo obtener la jornada laboral. Recargá la página.' })
    }

    let task
    if (recurrence) {
      // Tarea recurrente: crear la plantilla + materializar la primera ocurrencia.
      const params = buildRecurrenceParams({
        frequency:  recurrence.frequency,
        weekdays:   recurrence.weekdays,
        dayOfMonth: recurrence.dayOfMonth,
        month:      recurrence.month,
        startDate:  today,
      })
      const rec = await prisma.taskRecurrence.create({
        data: {
          workspaceId,
          userId,
          createdById: userId !== requesterId ? requesterId : null,
          projectId:   Number(projectId),
          description,
          frequency:   recurrence.frequency,
          weekdays:    params.weekdays,
          dayOfMonth:  params.dayOfMonth,
          month:       params.month,
          startDate:   today,
          endDate:     recurrence.endDate || null,
          scheduledTime,
          scheduledDurationMins,
          checklist: checklistTexts.length > 0 ? JSON.stringify(checklistTexts) : null,
          ...agentFields,
        },
      })
      const first = firstScheduledDate(rec)
      if (!first) {
        // La recurrencia no produce ninguna ocurrencia (ej. endDate antes del inicio).
        await prisma.taskRecurrence.update({ where: { id: rec.id }, data: { active: false } })
        return res.status(400).json({ error: 'La recurrencia no genera ninguna fecha válida' })
      }
      const created = await spawnInstance(prisma, rec, first, workDay.id)
      task = await prisma.task.findUnique({ where: { id: created.id }, include: taskInclude })
    } else {
      // Tarea normal o futura (one-off).
      task = await prisma.task.create({
        data: {
          description,
          projectId: Number(projectId),
          userId,
          workDayId: workDay.id,
          createdById: userId !== requesterId ? requesterId : null,
          scheduledFor: scheduledFor || null,
          dueDate,
          scheduledTime,
          scheduledDurationMins,
          checklist: checklistCreateData(checklistTexts),
          ...agentFields,
        },
        include: taskInclude,
      })
    }

    // Notificar solo si la tarea ya está activa (no programada a futuro): si es futura,
    // la notificación (y el link a la tarea) se verían antes de que la tarea exista/sea
    // visible para el destinatario (queda excluida de las listas hasta scheduledFor).
    if (!task.scheduledFor) {
      const desc = description.length > 60 ? description.slice(0, 57) + '...' : description

      if (userId !== requesterId) {
        const message = `te asignó una tarea: "${desc}"`
        await prisma.notification.create({
          data: {
            userId,
            actorId:    requesterId,
            taskId:     task.id,
            projectId:  Number(projectId),
            workspaceId,
            type:       'TASK_MENTION',
            message,
          },
        })
        sendPushToUser({ userId, workspaceId, type: 'TASK_MENTION', taskId: task.id, message: `${req.user.name} ${message}` }).catch(() => {})
      }

      // @menciones en la descripción: notifican aunque la tarea sea para uno mismo
      // (ej. "Para mí, avisale a @Fulano"). Si la mencionada es además la responsable,
      // no se duplica el aviso — ya recibió el de arriba.
      const mentioned = await resolveTaskMentions(description, workspaceId, requesterId, project)
      mentioned.delete(userId)
      if (mentioned.size > 0) {
        const mentionMessage = `te mencionó en una tarea: "${desc}"`
        await prisma.notification.createMany({
          data: Array.from(mentioned).map(uid => ({
            userId:      uid,
            actorId:     requesterId,
            taskId:      task.id,
            projectId:   Number(projectId),
            workspaceId,
            type:        'TASK_MENTION',
            message:     mentionMessage,
          })),
        })
        for (const uid of mentioned) {
          sendPushToUser({ userId: uid, workspaceId, type: 'TASK_MENTION', taskId: task.id, message: `${req.user.name} ${mentionMessage}` }).catch(() => {})
        }
      }
    }

    res.status(201).json(task)
  } catch (err) { next(err) }
}

async function startTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id

    // Scopear por workspace: evita que alguien con doble membresía (frecuente en
    // una agencia que trabaja con varios workspaces de clientes) mute una tarea
    // propia de OTRO workspace solo porque el id numérico coincide.
    const existing = await prisma.task.findFirst({
      where: { id: Number(req.params.id), workDay: { workspaceId } },
      include: { workDay: { select: { date: true } } },
    })
    if (!existing || existing.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (existing.isBacklog) return res.status(400).json({ error: 'Agregá la tarea al día primero para iniciarla.' })
    if (existing.status !== 'PENDING') return res.status(400).json({ error: 'Solo se puede iniciar una tarea pendiente.' })
    // Una tarea de agente no ocupa el lugar de "1 en curso" de la persona.
    if (!existing.isAgentTask) await assertNoActiveTask(userId, workspaceId)

    const taskId = Number(req.params.id)

    // Si esta Task es la "reserva" de una invitación de Calendario ya aceptada (ver
    // CalendarEventParticipant.taskId), iniciarla desde acá no debe arrancar solo esta
    // tarea individual: dispara la reunión real para TODOS los que aceptaron — mismo
    // flujo que "Iniciar reunión" desde el Calendario, sin tener que ir hasta ahí — y
    // el frontend redirige a la pestaña Reuniones del proyecto para tomar notas.
    // Si el usuario no tiene `canWrite` sobre el proyecto (no es admin/miembro del
    // equipo), se cae al inicio normal de su propia tarea, igual que si no estuviera
    // vinculada — no vale la pena bloquear con un error acá.
    const calendarLink = await prisma.calendarEventParticipant.findUnique({
      where: { taskId }, select: { eventId: true },
    })
    if (calendarLink) {
      const event = await loadEvent(calendarLink.eventId, workspaceId)
      if (event && event.projectId && !event.realMeetingId && await canWrite(req, event.projectId)) {
        try {
          const result = await startMeetingCore(event, { requesterId: userId, workspaceId, tz: req.workspace.timezone })
          return res.json({ meetingStarted: true, projectId: event.projectId, meetingId: result.meeting.id })
        } catch (e) {
          if (e.status) return res.status(e.status).json({ error: e.message })
          throw e
        }
      }
    }

    // Delegada a "cualquiera de mis agentes" (agentId null): queda asignada al
    // agente que la toma.
    const claimAgentId = existing.isAgentTask && existing.agentId == null ? requestAgentId(req) : null

    // Arrastrada de un día anterior: pasa a la jornada de hoy (ver lib/workDay.js).
    const rehome = await rehomeToTodayData(prisma, existing, { workspaceId, tz: req.workspace.timezone })

    const now = new Date()
    const [task] = await prisma.$transaction([
      prisma.task.update({
        where: { id: taskId, userId },
        data: { status: 'IN_PROGRESS', startedAt: now, ...rehome, ...(claimAgentId ? { agentId: claimAgentId } : {}), ...executorNameData(existing, req) },
        include: taskInclude,
      }),
      prisma.taskSession.create({ data: { taskId, startedAt: now } }),
    ])
    // Reabrir una tarea vinculada destilda su To-Do de L10 / de reunión de proyecto,
    // y reabre la próxima acción de Ventas si la tarea venía de una. Las piezas de
    // Contenido son la excepción deliberada: reabrir la tarea NO retrocede el estado
    // de la pieza (una pieza ya "Esperando aprobación" no debe volver a "Revisión
    // interna" solo porque alguien reabrió su tarea del dashboard).
    await prisma.eOSTodo.updateMany({ where: { taskId }, data: { done: false, completedAt: null } })
    await prisma.projectMeetingTodo.updateMany({ where: { taskId }, data: { done: false, completedAt: null } })
    await prisma.financeTask.updateMany({ where: { taskId }, data: { status: 'open', doneAt: null, doneById: null } })
    await prisma.leadAction.updateMany({ where: { taskId }, data: { status: 'pending', doneAt: null, doneById: null } })
    await notifyContentPieceTaskChange(task, req.workspace.id)

    // Aviso a seguidores y a quien la delegó. Solo al iniciar (no al reanudar, que
    // avisaría en cada pausa/retomo). Las tareas de agente no avisan, igual que al completar.
    if (!task.isAgentTask) {
      const recipients = await taskProgressRecipients(task, userId)
      if (recipients.size > 0) {
        const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description
        const message = `empezó "${desc}"`
        await prisma.notification.createMany({
          data: Array.from(recipients).map(uid => ({
            userId:      uid,
            actorId:     userId,
            taskId:      task.id,
            projectId:   task.projectId,
            workspaceId,
            type:        'STARTED',
            message,
          })),
        })
        for (const uid of recipients) {
          sendPushToUser({ userId: uid, workspaceId, type: 'STARTED', taskId: task.id, message: `${req.user.name} ${message}` }).catch(() => {})
        }
      }
    }

    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(handleActiveTaskConflict(err))
  }
}

async function pauseTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const taskId = Number(req.params.id)
    const existing = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } } })
    if (!existing || existing.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (existing.status !== 'IN_PROGRESS') return res.status(400).json({ error: 'Solo se puede pausar una tarea en curso.' })

    // Pausa por inactividad (el navegador la dispara a las 2 h sin actividad): manda
    // `idleSince`, el último momento con actividad, y la sesión termina ahí — si no,
    // esas 2 h sin tocar nada contaban como trabajo. Solo se acepta dentro de la
    // sesión abierta; cualquier otra cosa se ignora y pausa ahora.
    const now = new Date()
    let endAt = now
    const idleSince = req.body?.idleSince ? new Date(req.body.idleSince) : null
    if (idleSince && !Number.isNaN(idleSince.getTime()) && idleSince < now) {
      const open = await prisma.taskSession.findFirst({ where: { taskId, endedAt: null }, select: { startedAt: true } })
      if (open && idleSince > new Date(open.startedAt)) endAt = idleSince
    }
    const [task] = await prisma.$transaction([
      prisma.task.update({
        where: { id: taskId, userId: req.user.userId },
        data: { status: 'PAUSED', pausedAt: endAt },
        include: taskInclude,
      }),
      prisma.taskSession.updateMany({ where: { taskId, endedAt: null }, data: { endedAt: endAt } }),
    ])
    await notifyContentPieceTaskChange(task, req.workspace.id)
    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

async function resumeTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id

    const current = await prisma.task.findFirst({
      where: { id: Number(req.params.id), workDay: { workspaceId } },
      include: { workDay: { select: { date: true } } },
    })
    if (!current || current.userId !== userId) {
      return res.status(404).json({ error: 'Tarea no encontrada' })
    }
    if (current.isBacklog) return res.status(400).json({ error: 'Agregá la tarea al día primero para reanudarla.' })
    if (current.status !== 'PAUSED') return res.status(400).json({ error: 'Solo se puede reanudar una tarea pausada.' })
    if (!current.isAgentTask) await assertNoActiveTask(userId, req.workspace?.id)

    const now       = new Date()
    const pausedMs  = current.pausedAt ? now.getTime() - new Date(current.pausedAt).getTime() : 0
    const addedMins = Math.round(pausedMs / 60000)
    const taskId    = Number(req.params.id)
    // Arrastrada de un día anterior: pasa a la jornada de hoy (ver lib/workDay.js).
    const rehome    = await rehomeToTodayData(prisma, current, { workspaceId, tz: req.workspace.timezone })

    const [task] = await prisma.$transaction([
      prisma.task.update({
        where: { id: taskId },
        data: { status: 'IN_PROGRESS', pausedAt: null, pausedMinutes: { increment: addedMins }, ...rehome, ...executorNameData(current, req) },
        include: taskInclude,
      }),
      prisma.taskSession.create({ data: { taskId, startedAt: now } }),
    ])
    // Reanudar una tarea vinculada destilda su To-Do de L10 / de reunión de proyecto,
    // y reabre la próxima acción de Ventas si la tarea venía de una. Mismo criterio
    // que en startTask: una pieza de Contenido NO retrocede de estado acá.
    await prisma.eOSTodo.updateMany({ where: { taskId }, data: { done: false, completedAt: null } })
    await prisma.projectMeetingTodo.updateMany({ where: { taskId }, data: { done: false, completedAt: null } })
    await prisma.financeTask.updateMany({ where: { taskId }, data: { status: 'open', doneAt: null, doneById: null } })
    await prisma.leadAction.updateMany({ where: { taskId }, data: { status: 'pending', doneAt: null, doneById: null } })
    await notifyContentPieceTaskChange(task, req.workspace.id)
    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(handleActiveTaskConflict(err))
  }
}

async function completeTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const taskId = Number(req.params.id)
    const existing = await prisma.task.findFirst({
      where: { id: taskId, workDay: { workspaceId } },
      include: { workDay: { select: { date: true } } },
    })
    if (!existing || existing.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })

    // Completar directo, sin pasar por "en curso": una tarea PENDIENTE o PAUSADA se
    // puede cerrar (el caso real: la buscás por número en Cmd+K y ya la hiciste). Antes
    // había que iniciarla primero, lo que además chocaba con la tarea que tuvieras en
    // curso — completar directo no toca la regla de "una sola en curso".
    // Vale también vía MCP y también para las tareas de agente (modelo de confianza):
    // una tarea de agente cerrada sin `minutes` queda en 0, que es cobrar de menos y
    // nunca de más; la guía del agente le pide informar los minutos reales.
    const direct = existing.status === 'PENDING' || existing.status === 'PAUSED'
    if (existing.status !== 'IN_PROGRESS' && !direct) {
      const error = existing.status === 'BLOCKED' ? 'Desbloqueá la tarea antes de completarla.' : 'La tarea ya está completada.'
      return res.status(400).json({ error })
    }

    // Duración declarada (opcional) al completar directo una tarea que nunca se inició:
    // no hay sesiones de las que sacarla. Mismo tope que setDuration.
    const { minutes } = req.body || {}
    if (minutes != null) {
      if (existing.status !== 'PENDING') return res.status(400).json({ error: 'La duración solo se indica al completar una tarea sin empezar.' })
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_TASK_OVERRIDE_MINS) {
        return res.status(400).json({ error: `La duración tiene que ser un entero entre 0 y ${MAX_TASK_OVERRIDE_MINS} minutos.` })
      }
    }

    // Red de seguridad para la tarea que quedó IN_PROGRESS de un día previo (el cron de
    // medianoche no la pausó, o se inició antes de este fix): se cierra en la jornada de
    // hoy, no en la de ayer, así la cuenta el día en que efectivamente se terminó.
    const rehome = await rehomeToTodayData(prisma, existing, { workspaceId, tz: req.workspace.timezone })

    // Cerrar la tarea de un agente ES la respuesta que estaba esperando (el caso típico:
    // la dejó esperando una aprobación y se la damos completándola), así que tiene que
    // dejar rastro igual que destrabarla o comentarla. Sin esto el gesto más natural era
    // el único silencioso: la tarea quedaba cerrada, la pieza de Contenido avanzaba, y el
    // agente nunca se enteraba — ni al volver —, así que seguía trabajando sobre algo ya
    // resuelto. Completada por el agente mismo (vía MCP) no marca nada: ya lo sabe.
    const closedByOwner = existing.isAgentTask && requestAgentId(req) === null

    const now    = new Date()

    // Completar directo: se cierra como si se hubiera trabajado hasta ahora.
    // - PAUSADA: el tiempo desde la pausa cuenta como pausa (igual que resumeTask), si
    //   no la duración sumaría todo lo que estuvo parada.
    // - PENDIENTE: startedAt = ahora (muchas métricas filtran `startedAt: not null`) y
    //   la duración, si se declaró, como minutesOverride.
    // Las dos salen del Backlog y de "Programadas": una tarea completada no puede quedar
    // escondida detrás de una fecha futura ni marcada como depósito.
    // `completionData` (lib/taskClose.js) es el criterio único que comparten todos
    // los caminos que completan una tarea.
    let directData = completionData(existing, now)
    if (existing.status === 'PENDING' && minutes != null) directData.minutesOverride = minutes
    if (direct) directData = { ...directData, isBacklog: false, scheduledFor: null }
    // Delegada a "cualquiera de mis agentes" (agentId null) y cerrada por un agente sin
    // haberla iniciado: queda asignada a quien la cerró, igual que en startTask.
    const claimAgentId = existing.isAgentTask && existing.agentId == null ? requestAgentId(req) : null
    if (claimAgentId) directData.agentId = claimAgentId

    const [task] = await prisma.$transaction([
      prisma.task.update({
        where:   { id: taskId, userId },
        // createdByAgentSeenAt: null → si la creó un agente, le queda la novedad en su
        // bandeja (GET /tasks/agent-updates), también si se completa de nuevo.
        data:    {
          status: 'COMPLETED', completedAt: now, pausedAt: null, createdByAgentSeenAt: null,
          ...(closedByOwner ? { agentUpdateAt: now, agentUpdateKind: 'completed' } : {}),
          ...directData, ...rehome, ...executorNameData(existing, req),
        },
        include: taskInclude,
      }),
      prisma.taskSession.updateMany({ where: { taskId, endedAt: null }, data: { endedAt: now } }),
    ])

    // Canales de salida hacia el agente (webhook / despertador), mismo criterio que el
    // desbloqueo: la novedad ya quedó marcada arriba, que es lo que no puede fallar;
    // esto es el empujón para no esperar a que alguien lo invoque.
    if (closedByOwner) notifyAgentOfNewsInBackground({ event: 'task.completed', task, workspaceId })

    await closeNotifications({ taskId, type: { in: ['BLOCKED', 'TASK_DUE'] } })

    // Lo que completa un agente no genera aviso: es trabajo de su dueño, que ya lo ve
    // en la pestaña "Agentes" — un agente que cierra 20 tareas por día llenaría la campana.
    const recipients = task.isAgentTask ? new Set() : await taskProgressRecipients(task, userId)
    if (recipients.size > 0) {
      const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description
      const message = `completó "${desc}"`
      await prisma.notification.createMany({
        data: Array.from(recipients).map(uid => ({
          userId:      uid,
          actorId:     userId,
          taskId:      task.id,
          projectId:   task.projectId,
          workspaceId,
          type:        'COMPLETED',
          message,
        })),
      })
      for (const uid of recipients) {
        sendPushToUser({ userId: uid, workspaceId, type: 'COMPLETED', taskId: task.id, message: `${req.user.name} ${message}` }).catch(() => {})
      }
    }

    // Si la tarea está vinculada a un To-Do (L10 o reunión de proyecto), tildarlo (sync un sentido: tarea → To-Do).
    await prisma.eOSTodo.updateMany({ where: { taskId: task.id }, data: { done: true, completedAt: now } })
    await prisma.projectMeetingTodo.updateMany({ where: { taskId: task.id }, data: { done: true, completedAt: now } })
    await prisma.financeTask.updateMany({ where: { taskId: task.id }, data: { status: 'done', doneAt: now, doneById: userId } })

    // Si la tarea es la de un participante de una reunión de proyecto, la reunión se
    // cierra sola en cuanto TODOS los participantes hayan completado la suya —
    // nadie tiene que entrar a la pestaña de Reuniones a apretar "Finalizar".
    const meetingParticipant = await prisma.projectMeetingParticipant.findUnique({
      where:  { taskId: task.id },
      select: { meetingId: true },
    })
    if (meetingParticipant) await maybeAutoFinishMeeting(meetingParticipant.meetingId)

    // Si viene de una pieza de Contenido, avanzarla — a diferencia de los to-dos de
    // arriba esto NO es un updateMany ciego: hace falta leer el estado ACTUAL de la
    // pieza para saber a qué estado avanza (ADVANCE_ON_TASK_DONE), y dejar el salto
    // registrado en su historial (ContentStatusEvent). Fuera del mapa (ej. una pieza
    // ya aprobada) no pasa nada — completar la tarea no la mueve. Esta tarea es UN
    // TRAMO del historial de la pieza (Task.contentPieceId, sin unique) — completarla
    // no significa que la pieza en sí terminó, solo que este responsable terminó su
    // parte; el próximo tramo se crea aparte vía "Enviar al dashboard".
    if (task.contentPieceId) {
      const linkedPiece = await prisma.contentPiece.findUnique({ where: { id: task.contentPieceId } })
      if (linkedPiece) {
        const toStatus = nextOnTaskDone(linkedPiece.status)
        if (toStatus) {
          await prisma.contentPiece.update({ where: { id: linkedPiece.id }, data: statusSideEffects(toStatus) })
          await logEvent({
            pieceId: linkedPiece.id, workspaceId: linkedPiece.workspaceId,
            action: 'task_completed', fromStatus: linkedPiece.status, toStatus, req,
          })
        }
        // Se reemite siempre, avance o no la pieza de estado: `piece.currentTask.status`
        // pasó a COMPLETED y la Tabla/Kanban/Calendario necesitan enterarse para
        // dejar de mostrar "en curso".
        emitPieceUpdated(linkedPiece.workspaceId, linkedPiece.projectId, linkedPiece.id)
      }
    }

    // Si viene de una próxima acción de Ventas, resolverla también (sync en ambos
    // sentidos con el botón "Resolver" del lead — ver leads.controller.js resolveAction).
    const linkedAction = await prisma.leadAction.findUnique({
      where: { taskId: task.id },
      select: { id: true, leadId: true, workspaceId: true, title: true, status: true, followupDay: true },
    })
    if (linkedAction && linkedAction.status !== 'done') {
      await prisma.leadAction.update({ where: { id: linkedAction.id }, data: { status: 'done', doneAt: now, doneById: userId } })
      try {
        await prisma.leadActivity.create({
          data: {
            workspaceId: linkedAction.workspaceId, leadId: linkedAction.leadId, userId,
            kind: 'event', type: 'next_action_done',
            content: `resolvió la acción: "${linkedAction.title}" (desde su tarea)`,
          },
        })
      } catch (err) { console.error('[ventas] log next_action_done error:', err.message) }
      if (linkedAction.followupDay) {
        await proposalFollowup.scheduleNext({ req, leadId: linkedAction.leadId, afterDay: linkedAction.followupDay })
      }
    }

    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

async function blockTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const { reason } = req.body
    if (!reason?.trim()) return res.status(400).json({ error: 'La razón del bloqueo es requerida' })
    const taskId = Number(req.params.id)
    const existing = await prisma.task.findFirst({ where: { id: taskId, workDay: { workspaceId } } })
    if (!existing || existing.userId !== userId) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (existing.status !== 'IN_PROGRESS') return res.status(400).json({ error: 'Solo se puede bloquear una tarea en curso.' })

    const now    = new Date()
    const [task] = await prisma.$transaction([
      prisma.task.update({
        where: { id: taskId, userId },
        data: { status: 'BLOCKED', blockedReason: reason.trim(), pausedAt: now, ...executorNameData(existing, req) },
        include: taskInclude,
      }),
      prisma.taskSession.updateMany({ where: { taskId, endedAt: null }, data: { endedAt: now } }),
    ])

    // Tarea de agente: el bloqueo es el agente pidiéndole ayuda a su dueño — le llega
    // solo a esa persona (no al equipo del proyecto), sin actor (lo hizo el agente, no
    // ella) y con el mensaje autocontenido, igual que las notificaciones del cliente.
    if (task.isAgentTask) {
      const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description
      const message = `Tu agente ${task.agent || task.agentName ? `«${formatAgentName(task.agent, task.agentName)}» ` : ''}bloqueó "${desc}": ${reason.trim()}`
      await prisma.notification.create({
        data: { userId: task.userId, actorId: null, taskId: task.id, projectId: task.projectId, workspaceId, type: 'BLOCKED', message },
      })
      sendPushToUser({ userId: task.userId, workspaceId, type: 'BLOCKED', taskId: task.id, message }).catch(() => {})
      await notifyContentPieceTaskChange(task, workspaceId)
      return res.json(task)
    }

    // Destinatarios: miembros del proyecto + seguidores + quien delegó la tarea, igual
    // que al completarla — así el bloqueo llega a quien más lo necesita, no solo al equipo.
    const recipients = await taskLifecycleRecipients(task, userId)
    if (recipients.size > 0) {
      const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description
      const message = `bloqueó "${desc}": ${reason.trim()}`
      await prisma.notification.createMany({
        data: Array.from(recipients).map(uid => ({
          userId:      uid,
          actorId:     userId,
          taskId:      task.id,
          projectId:   task.projectId,
          workspaceId,
          type:        'BLOCKED',
          message,
        })),
      })
      for (const uid of recipients) {
        sendPushToUser({ userId: uid, workspaceId, type: 'BLOCKED', taskId: task.id, message: `${req.user.name} ${message}` }).catch(() => {})
      }
    }

    await notifyContentPieceTaskChange(task, workspaceId)
    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

async function unblockTask(req, res, next) {
  try {
    const userId = req.user.userId
    const workspaceId = req.workspace.id

    const current = await prisma.task.findFirst({
      where: { id: Number(req.params.id), workDay: { workspaceId } },
      include: { workDay: { select: { date: true } } },
    })
    if (!current || current.userId !== userId) {
      return res.status(404).json({ error: 'Tarea no encontrada' })
    }
    if (current.isBacklog) return res.status(400).json({ error: 'Agregá la tarea al día primero para desbloquearla.' })
    if (current.status !== 'BLOCKED') return res.status(400).json({ error: 'Solo se puede desbloquear una tarea bloqueada.' })
    if (!current.isAgentTask) await assertNoActiveTask(userId, req.workspace?.id)

    // Tarea de agente destrabada por su dueño DESDE LA APP: queda PAUSADA, no en curso.
    // En ese momento nadie está trabajando (un agente solo actúa cuando lo invocan), y
    // dejarla IN_PROGRESS le sumaba tiempo real hasta el cron de medianoche — tiempo de
    // agente que consume horas contratadas y se le informa al cliente (ver
    // lib/agentTasks.js). PAUSED y no PENDING para no perder lo trabajado antes del
    // bloqueo: `resumeTask` conserva `startedAt`, `startTask` lo pisa. El agente la
    // retoma con task_resume / task_working_on.
    // Desbloqueada por el agente mismo (vía MCP): sigue el camino de siempre, porque ahí
    // sí hay alguien trabajando — es el paso `unblock` de `task_working_on`.
    const byAgent = requestAgentId(req) !== null
    const parked  = current.isAgentTask && !byAgent

    // "Desbloquear con respuesta": el agente bloqueó para preguntar algo, así que lo que
    // escribe la persona al destrabarlo queda como comentario de la tarea, que es donde
    // el agente lo lee (task_comments_list). Solo en tareas de agente: en una tarea
    // humana el que desbloquea es el que estaba bloqueado, y un comentario sin las
    // notificaciones de addComment sería un canal silencioso.
    const reply = current.isAgentTask && typeof req.body?.reply === 'string' ? req.body.reply.trim() : ''

    const now       = new Date()
    const blockedMs = current.pausedAt ? now.getTime() - new Date(current.pausedAt).getTime() : 0
    const addedMins = Math.round(blockedMs / 60000)
    const taskId    = Number(req.params.id)
    // Arrastrada de un día anterior: pasa a la jornada de hoy (ver lib/workDay.js).
    const rehome    = await rehomeToTodayData(prisma, current, { workspaceId, tz: req.workspace.timezone })

    const [task] = await prisma.$transaction([
      prisma.task.update({
        where: { id: taskId },
        data: parked
          // pausedAt: now → el tramo que va desde acá hasta que el agente la retome
          // también cuenta como pausa, no como trabajo.
          ? {
              status: 'PAUSED', blockedReason: null, pausedAt: now, pausedMinutes: { increment: addedMins },
              agentUpdateAt: now, agentUpdateKind: 'unblocked', ...rehome,
            }
          : { status: 'IN_PROGRESS', blockedReason: null, pausedAt: null, pausedMinutes: { increment: addedMins }, ...rehome },
        include: taskInclude,
      }),
      ...(parked ? [] : [prisma.taskSession.create({ data: { taskId, startedAt: now } })]),
      ...(reply ? [prisma.taskComment.create({ data: { taskId, userId, content: reply } })] : []),
    ])

    // Canales de salida hacia el agente (webhook / despertador). La novedad ya quedó
    // marcada arriba en `agentUpdateAt`, que es lo que no puede fallar; esto es el
    // empujón para que no haya que esperar a que alguien lo invoque. En segundo plano:
    // el despertador es un loop de LLM y puede tardar minutos.
    if (parked) notifyAgentOfNewsInBackground({ event: 'task.unblocked', task, workspaceId })

    await closeNotifications({ taskId, type: 'BLOCKED' })

    // Cierra el loop del BLOCKED: avisa a los mismos destinatarios que se desbloqueó.
    // En una tarea de agente el bloqueo solo le llegó a su dueño, que es quien la destraba.
    const recipients = task.isAgentTask ? new Set() : await taskLifecycleRecipients(task, userId)
    if (recipients.size > 0) {
      const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description
      const message = `desbloqueó "${desc}"`
      await prisma.notification.createMany({
        data: Array.from(recipients).map(uid => ({
          userId:      uid,
          actorId:     userId,
          taskId:      task.id,
          projectId:   task.projectId,
          workspaceId,
          type:        'UNBLOCKED',
          message,
        })),
      })
      for (const uid of recipients) {
        sendPushToUser({ userId: uid, workspaceId, type: 'UNBLOCKED', taskId: task.id, message: `${req.user.name} ${message}` }).catch(() => {})
      }
    }

    await notifyContentPieceTaskChange(task, workspaceId)
    res.json(task)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(handleActiveTaskConflict(err))
  }
}

async function editTask(req, res, next) {
  try {
    const id = Number(req.params.id)
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const requesterId = req.user.userId
    const { description, projectId, targetUserId, scheduledFor } = req.body
    // La app siempre manda la descripción; por MCP es opcional (ej. solo reasignar).
    if (description !== undefined && !description?.trim()) return res.status(400).json({ error: 'La descripción es requerida' })

    // Scopear por workspace: evita que un admin/owner edite tareas de otros workspaces vía ID.
    const task = await prisma.task.findFirst({ where: { id, workDay: { workspaceId } } })
    if (!task) return res.status(404).json({ error: 'Tarea no encontrada' })
    // Quién edita: el responsable, quien delegó la tarea (createdById: la escribió para
    // otra persona, así que corregirla, moverla o pasársela a alguien más es gestionar lo
    // que encargó — ya podía borrarla, y editar no puede ser más estricto que borrar) y
    // admin/owner. El detalle de la tarea (TaskCommentsModal `canEdit`) usa el mismo
    // criterio; antes le mostraba el lápiz a quien delegó y acá le daba 403.
    // Vía MCP un agente solo edita tareas de su dueño (aunque el dueño sea admin).
    const viaAgent = requestAgentId(req) !== null
    const canEditTask = viaAgent
      ? task.userId === requesterId
      : (isAdmin(req) || task.userId === requesterId || (task.createdById != null && task.createdById === requesterId))
    if (!canEditTask) {
      return res.status(403).json({ error: viaAgent ? 'Un agente solo puede editar tareas de la persona para la que trabaja' : 'Solo el responsable, quien delegó la tarea o un admin pueden editarla' })
    }

    // Reasignar proyecto/responsable de una tarea ya completada reescribe en silencio
    // las horas históricas de Productividad/Reportes (se leen por userId+projectId).
    // Solo se permite corregir la descripción.
    if (task.status === 'COMPLETED') {
      if ((projectId != null && Number(projectId) !== task.projectId) || (targetUserId != null && Number(targetUserId) !== task.userId)) {
        return res.status(409).json({ error: 'No se puede cambiar el proyecto o el responsable de una tarea completada' })
      }
    }

    const desc = description !== undefined ? description.trim() : task.description
    const data = { description: desc }

    // ── Proyecto ── (debe existir, pertenecer al workspace y estar activo: mover una
    // tarea a un proyecto dado de baja la escondería del Dashboard; crearla ya lo exige)
    let targetProject = null
    if (projectId != null && Number(projectId) !== task.projectId) {
      targetProject = await prisma.project.findFirst({ where: { id: Number(projectId), workspaceId, active: true } })
      if (!targetProject) return res.status(400).json({ error: 'Proyecto inválido' })
      data.projectId = Number(projectId)
    }

    // Proyecto privado (ver concepto "Proyectos privados"): mover o reasignar sigue la
    // misma barrera que `create`. Quien edita tiene que ser del equipo (o admin/owner),
    // y el responsable que queda también; si no, la tarea aparece en el dashboard de
    // alguien que no puede abrir ese proyecto.
    const effectiveProject = targetProject
      ?? await prisma.project.findUnique({ where: { id: task.projectId }, select: { id: true, isPrivate: true } })
    const reassignTo = targetUserId != null && Number(targetUserId) !== task.userId ? Number(targetUserId) : null
    if (data.projectId != null || reassignTo != null) {
      const privateErr = await privateTaskError(req, effectiveProject, reassignTo ?? task.userId)
      if (privateErr) return res.status(privateErr.status).json({ error: privateErr.error, code: privateErr.code })
    }

    // ── Responsable ── (debe ser miembro activo del workspace; se re-engancha al
    // workday de hoy del nuevo responsable, como en la creación, para que la tarea
    // aparezca en su dashboard — las consultas de "hoy" filtran por workDayId).
    if (targetUserId != null && Number(targetUserId) !== task.userId) {
      const newUserId = Number(targetUserId)
      const targetMember = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: newUserId } },
      })
      if (!targetMember || !targetMember.active) {
        return res.status(400).json({ error: 'El usuario no pertenece a este workspace' })
      }
      data.userId = newUserId
      // Una tarea humana en curso no se pasa a otra persona: le llegaría con el cronómetro
      // andando, ocupando su lugar de "1 en curso" sin que la haya iniciado (y chocando con
      // el índice one_active_task_per_user si ya tenía otra), y el tiempo de quien la venía
      // trabajando quedaría a nombre de la nueva. Primero se pausa.
      if (!task.isAgentTask && task.status === 'IN_PROGRESS') {
        return res.status(409).json({ error: 'La tarea está en curso: pausala antes de pasársela a otra persona' })
      }
      // Quien la delegó se la vuelve a quedar: createdById vuelve a null, que es la
      // convención de "la creó su responsable" (si no, figuraría delegada a sí misma).
      if (task.createdById != null && newUserId === task.createdById) data.createdById = null
      // Un agente trabaja solo para su dueño: reasignar una tarea de agente a otra
      // persona la vuelve una tarea humana de esa persona. En curso no se puede (pasaría
      // a ocupar su lugar de "1 en curso" sin que esa persona la haya iniciado).
      if (task.isAgentTask) {
        if (task.status === 'IN_PROGRESS') {
          return res.status(409).json({ error: 'El agente está trabajando en esta tarea: pausala antes de reasignarla' })
        }
        data.isAgentTask = false
        data.agentId = null
        data.agentName = null
      }
      const workDay = await getOrCreateWorkDay(prisma, { userId: newUserId, workspaceId, date: todayString(tz) })
      if (workDay) data.workDayId = workDay.id
    }

    // ── Fecha programada ── (solo para tareas futuras one-off; las recurrentes
    // controlan sus fechas vía la plantilla, no se editan acá).
    if (scheduledFor !== undefined && task.scheduledFor && !task.recurrenceId) {
      const isYMD = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
      const today = todayString(tz)
      if (!isYMD(scheduledFor)) return res.status(400).json({ error: 'Fecha inválida (formato YYYY-MM-DD)' })
      if (scheduledFor <= today) return res.status(400).json({ error: 'La fecha debe ser posterior a hoy.' })
      data.scheduledFor = scheduledFor
    }

    // ── Fecha límite ── (lib/taskDueDate.js). Una tarea completada conserva la suya
    // como historial: cambiarla después reescribiría si se entregó a tiempo.
    const dueParsed = parseDueDateInput(req.body.dueDate, {
      today: todayString(tz),
      scheduledFor: data.scheduledFor !== undefined ? data.scheduledFor : task.scheduledFor,
      current: task.dueDate,
    })
    if (dueParsed.error) return res.status(400).json({ error: dueParsed.error })
    if (!dueParsed.skip && dueParsed.value !== task.dueDate) {
      if (task.status === 'COMPLETED') return res.status(409).json({ error: 'No se puede cambiar la fecha límite de una tarea completada' })
      data.dueDate = dueParsed.value
    }

    // ── Bloqueo horario en el Calendario ── (ver Task.scheduledTime) — editable en
    // cualquier tarea (normal, futura o una instancia recurrente puntual; no toca la
    // plantilla). `scheduledTime: null` lo saca del calendario.
    if (req.body.scheduledTime !== undefined) {
      if (req.body.scheduledTime === null) {
        data.scheduledTime = null
        data.scheduledDurationMins = null
      } else {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(req.body.scheduledTime)) {
          return res.status(400).json({ error: 'Hora inválida (formato HH:MM)' })
        }
        data.scheduledTime = req.body.scheduledTime
        if (req.body.scheduledDurationMins != null) {
          const dur = Number(req.body.scheduledDurationMins)
          if (!Number.isInteger(dur) || dur < 5 || dur > 8 * 60) {
            return res.status(400).json({ error: 'Duración inválida' })
          }
          data.scheduledDurationMins = dur
        }
      }
    }

    // scope=series en una instancia recurrente: actualiza la plantilla + las instancias
    // futuras no completadas (las completadas conservan su texto histórico). Se propagan
    // descripción y proyecto; responsable/fecha quedan por instancia.
    if (req.query.scope === 'series' && task.recurrenceId) {
      const seriesData = { description: desc, ...(data.projectId != null ? { projectId: data.projectId } : {}) }
      await prisma.$transaction([
        prisma.taskRecurrence.update({ where: { id: task.recurrenceId }, data: seriesData }),
        prisma.task.updateMany({
          where: { recurrenceId: task.recurrenceId, status: { not: 'COMPLETED' } },
          data:  seriesData,
        }),
        prisma.task.update({ where: { id }, data }),
      ])
    } else {
      await prisma.task.update({ where: { id }, data })
    }

    // @menciones nuevas en la descripción editada: solo avisa a quien se agrega de nuevo
    // (si ya estaba mencionado en la versión anterior, no se repite el aviso). Igual que en
    // la creación, se salta si la tarea sigue programada a futuro (no visible todavía).
    const stillFuture = data.scheduledFor !== undefined ? data.scheduledFor : task.scheduledFor
    if (!stillFuture && desc !== task.description && (desc.includes('@') || task.description.includes('@'))) {
      // Mismo pool que al crear: en un proyecto privado, solo su equipo y admin/owner
      // (mencionar a alguien de afuera le mandaba el texto de la tarea).
      const users = await mentionableUsers(workspaceId, effectiveProject)
      const before = resolveMentions(task.description, users, requesterId)
      const after  = resolveMentions(desc, users, requesterId)
      // El nuevo responsable ya recibe el aviso de asignación (abajo): no duplicarlo.
      const newlyMentioned = [...after].filter(uid => !before.has(uid) && uid !== data.userId)
      if (newlyMentioned.length > 0) {
        const shortDesc = desc.length > 60 ? desc.slice(0, 57) + '...' : desc
        await prisma.notification.createMany({
          data: newlyMentioned.map(uid => ({
            userId:      uid,
            actorId:     requesterId,
            taskId:      id,
            projectId:   data.projectId ?? task.projectId,
            workspaceId,
            type:        'TASK_MENTION',
            message:     `te mencionó en una tarea: "${shortDesc}"`,
          })),
        })
      }
    }

    // Aviso al nuevo responsable (mismo mensaje que al crear una tarea asignada). Si
    // sigue programada a futuro, igual que en la creación, no se avisa todavía.
    if (data.userId != null && data.userId !== requesterId && !stillFuture) {
      const shortDesc = desc.length > 60 ? desc.slice(0, 57) + '...' : desc
      const message = `te asignó una tarea: "${shortDesc}"`
      await prisma.notification.create({
        data: {
          userId: data.userId, actorId: requesterId, taskId: id,
          projectId: data.projectId ?? task.projectId, workspaceId,
          type: 'TASK_MENTION', message,
        },
      })
      sendPushToUser({ userId: data.userId, workspaceId, type: 'TASK_MENTION', taskId: id, message: `${req.user.name} ${message}` }).catch(() => {})
    }

    // Reasignada por alguien que no era su responsable (quien la delegó o un admin): el
    // responsable anterior no la ve más en su Dashboard, así que se le avisa a dónde fue.
    // Si se la pasó él mismo ("Delegar a otra persona"), ya lo sabe. Una tarea que todavía
    // no aparece (scheduledFor futuro) tampoco la veía: no hay nada que avisar.
    if (data.userId != null && task.userId !== requesterId && !stillFuture) {
      const newOwner = await prisma.user.findUnique({ where: { id: data.userId }, select: { name: true } })
      const shortDesc = desc.length > 60 ? desc.slice(0, 57) + '...' : desc
      const message = data.userId === requesterId
        ? `se quedó con tu tarea "${shortDesc}"`
        : `le pasó tu tarea "${shortDesc}" a ${newOwner?.name ?? 'otra persona'}`
      await prisma.notification.create({
        data: {
          userId: task.userId, actorId: requesterId, taskId: id,
          projectId: data.projectId ?? task.projectId, workspaceId,
          type: 'TASK_MENTION', message,
        },
      })
      sendPushToUser({ userId: task.userId, workspaceId, type: 'TASK_MENTION', taskId: id, message: `${req.user.name} ${message}` }).catch(() => {})
    }

    // Fecha límite cambiada: avisa a la otra parte de una tarea delegada. Si en la misma
    // edición se reasignó, el nuevo responsable ya recibió el aviso de asignación (y ve
    // la fecha en la tarea): no se le suma otro.
    if (data.dueDate !== undefined && data.userId == null) {
      await notifyDueChange(prisma, {
        task: { ...task, ...data, id }, prev: task.dueDate, next: data.dueDate,
        actorId: requesterId, actorName: req.user.name, workspaceId, today: todayString(tz),
      })
    }

    const updated = await prisma.task.findUnique({ where: { id }, include: taskInclude })
    res.json(updated)
  } catch (err) { next(err) }
}

async function remove(req, res, next) {
  try {
    const id = Number(req.params.id)
    const task = await prisma.task.findFirst({
      where: { id, workDay: { workspaceId: req.workspace.id } },
    })
    if (!task) return res.status(404).json({ error: 'Tarea no encontrada' })

    // Vía MCP un agente borra tareas de agente ABIERTAS de su dueño que le tocan (las
    // suyas o las delegadas a "cualquiera"), y además las tareas de su dueño que creó
    // un agente de él — para unificar duplicadas (ver "Tareas sin duplicados" en
    // mcp/guide.js) —, siempre que no tengan tiempo registrado: ese tiempo ya cuenta
    // como horas del proyecto frente al cliente. Nunca tareas que creó una persona,
    // de otra persona aunque el dueño sea admin, ni completadas (son historial:
    // informe al cliente, métricas).
    const agentId = requestAgentId(req)
    const isOwnAgentWork = (row) => row.isAgentTask && row.userId === req.user.userId
      && (row.agentId === null || row.agentId === agentId)
    // createdById queda null cuando quien crea se asigna la tarea a sí mismo: con
    // createdByAgentId seteado, fue un agente del dueño creándosela a su dueño.
    const isAgentMadeForOwner = !task.isAgentTask && task.userId === req.user.userId
      && task.createdByAgentId != null
      && (task.createdById == null || task.createdById === req.user.userId)
    if (agentId !== null) {
      if (!isOwnAgentWork(task) && !isAgentMadeForOwner) {
        return res.status(403).json({ error: 'Un agente solo puede eliminar tareas de agente de su lista de trabajo, o tareas de su dueño que creó un agente' })
      }
      if (task.status === 'COMPLETED') {
        return res.status(400).json({ error: 'No se puede eliminar una tarea ya completada' })
      }
      if (isAgentMadeForOwner && !isOwnAgentWork(task)) {
        if (task.recurrenceId) {
          return res.status(403).json({ error: 'Una tarea recurrente de la persona no se elimina por MCP: dejale un comentario y que lo decida ella' })
        }
        const sessions = await prisma.taskSession.count({ where: { taskId: id } })
        if (sessions > 0) {
          return res.status(409).json({ error: 'La persona ya registró tiempo en esta tarea: no se elimina. Dejale un comentario ("Duplicada de #id") y que lo decida ella' })
        }
      }
    } else if (!isAdmin(req) && task.userId !== req.user.userId && task.createdById !== req.user.userId) {
      // Puede borrar: admin/owner del workspace, el dueño de la tarea, o quien la delegó (creador)
      return res.status(403).json({ error: 'No tenés permiso para eliminar esta tarea' })
    }

    // scope=series en una instancia recurrente: elimina toda la serie. Borra la plantilla
    // (lo que pone recurrenceId=null en las instancias completadas, conservando el historial)
    // y elimina explícitamente las instancias NO completadas (esta + las futuras pendientes).
    if (req.query.scope === 'series' && task.recurrenceId) {
      const recId = task.recurrenceId
      if (agentId !== null) {
        const rec = await prisma.taskRecurrence.findUnique({ where: { id: recId } })
        if (!rec || !isOwnAgentWork(rec)) {
          return res.status(403).json({ error: 'Un agente solo puede eliminar series de agente de su lista de trabajo' })
        }
      }
      const instances = await prisma.task.findMany({
        where: { recurrenceId: recId, status: { not: 'COMPLETED' } },
        select: { id: true },
      })
      const ids = instances.map(t => t.id)
      await prisma.$transaction([
        prisma.notification.deleteMany({ where: { taskId: { in: ids } } }),
        prisma.task.deleteMany({ where: { id: { in: ids } } }),
        prisma.taskRecurrence.delete({ where: { id: recId } }),
      ])
      return res.json({ ok: true, deletedSeries: true, deletedCount: ids.length })
    }

    // Tarea delegada (creador != asignado) borrada por alguien que no es el propio
    // delegante: deja un aviso — no se autonotifica quien borra su propia delegación.
    const notifyCreatedById = (task.createdById && task.createdById !== task.userId && task.createdById !== req.user.userId)
      ? task.createdById
      : null

    // Notification no tiene cascade sobre Task — borrarlas antes para evitar el FK constraint
    await prisma.$transaction([
      prisma.notification.deleteMany({ where: { taskId: id } }),
      prisma.task.delete({ where: { id } }),
      ...(notifyCreatedById ? [
        prisma.deletedTaskNotice.create({
          data: {
            workspaceId: req.workspace.id,
            projectId: task.projectId,
            description: task.description,
            userId: task.userId,
            createdById: notifyCreatedById,
            deletedById: req.user.userId,
          },
        }),
        prisma.notification.create({
          data: {
            userId: notifyCreatedById,
            actorId: req.user.userId,
            workspaceId: req.workspace.id,
            projectId: task.projectId,
            type: 'TASK_DELETED',
            message: `eliminó la tarea "${task.description}" que le habías delegado`,
          },
        }),
      ] : []),
    ])
    if (notifyCreatedById) {
      emitTo(`user:${notifyCreatedById}`, 'notification:new', { type: 'TASK_DELETED' })
    }
    res.json({ ok: true })
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Tarea no encontrada' })
    next(err)
  }
}

const MAX_TASK_OVERRIDE_MINS = 1440 // 24h — ver setDuration

async function setDuration(req, res, next) {
  try {
    const id = Number(req.params.id)
    const { minutes } = req.body
    if (!Number.isInteger(minutes) || minutes < 0) {
      return res.status(400).json({ error: 'minutes debe ser un entero mayor o igual a 0' })
    }
    // Tope duro de un día. `minutesOverride` es la única vía por la que un agente de IA
    // registra su tiempo (task_set_duration), y ese tiempo ahora se le muestra al cliente
    // y consume las horas contratadas del proyecto — un valor absurdo (segundos pasados
    // como minutos, o una alucinación) no puede entrar. `taskMins` no lo puede atajar:
    // su tope de 8h aplica solo a la rama sin override, y bajarlo en lectura cambiaría
    // también las duraciones que las personas editan a mano con el mismo campo.
    if (minutes > MAX_TASK_OVERRIDE_MINS) {
      return res.status(400).json({ error: `La duración no puede superar ${MAX_TASK_OVERRIDE_MINS} minutos (24 horas)` })
    }
    // Scopear por workspace: evita editar la duración de tareas de otros workspaces vía ID.
    const task = await prisma.task.findFirst({ where: { id, workDay: { workspaceId: req.workspace.id } } })
    if (!task) return res.status(404).json({ error: 'Tarea no encontrada' })
    if (task.status !== 'COMPLETED') {
      return res.status(400).json({ error: 'Solo se puede editar la duración de tareas completadas' })
    }
    if (!isAdmin(req) && task.userId !== req.user.userId) {
      return res.status(403).json({ error: 'No tenés permiso para editar esta tarea' })
    }
    const updated = await prisma.task.update({ where: { id }, data: { minutesOverride: minutes }, include: taskInclude })
    res.json(updated)
  } catch (err) { next(err) }
}

module.exports = { create, startTask, pauseTask, resumeTask, completeTask, blockTask, unblockTask, editTask, remove, setDuration }
