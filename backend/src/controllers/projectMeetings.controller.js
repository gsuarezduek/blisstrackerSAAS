const prisma = require('../lib/prisma')
const { todayString } = require('../utils/dates')
const { isAdmin, canWrite, privateTaskError } = require('../lib/projectAccess')
const { closeMeeting, ensureWorkDay, createDashboardTaskForTodo, startMeetingParticipants } = require('../lib/projectMeetingLifecycle')
const { getTranscriptionStatus, transcribeAudio } = require('../services/transcription.service')
const { createMessage } = require('../lib/claude')
const { parseAIJson } = require('../utils/parseAIJson')

const VALID_TYPE = ['internal', 'client']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DEFAULT_MEETINGS_PAGE_SIZE = 5
const MAX_MEETINGS_PAGE_SIZE = 100

// ─── Helpers ────────────────────────────────────────────────────────────────

// Resuelve :id (numérico o name) a un projectId del workspace actual.
async function resolveProjectId(param, workspaceId) {
  const num = Number(param)
  if (Number.isInteger(num) && num > 0) {
    const p = await prisma.project.findFirst({ where: { id: num, workspaceId }, select: { id: true } })
    return p?.id ?? null
  }
  const p = await prisma.project.findFirst({ where: { name: param, workspaceId }, select: { id: true } })
  return p?.id ?? null
}

// Devuelve los miembros activos del workspace marcando quiénes son del equipo
// del proyecto (`inTeam`), para poder agrupar el selector de responsable.
async function getMembers(workspaceId, projectId) {
  const [rows, teamRows] = await Promise.all([
    prisma.workspaceMember.findMany({
      where:   { workspaceId, active: true },
      include: { user: { select: { id: true, name: true, avatar: true } } },
      orderBy: { user: { name: 'asc' } },
    }),
    prisma.projectMember.findMany({ where: { projectId }, select: { userId: true } }),
  ])
  const teamIds = new Set(teamRows.map(t => t.userId))
  return rows.map(m => ({
    id: m.user.id, name: m.user.name, avatar: m.user.avatar, role: m.role,
    inTeam: teamIds.has(m.user.id),
  }))
}

// Participantes y responsables de to-dos reciben una tarea del proyecto (al iniciar o
// al cerrar la reunión): en uno privado pasan por la misma barrera que POST /api/tasks.
// Se valida al asignar, que es cuando todavía se puede avisar con un error.
async function assigneeError(req, projectId, userId) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, isPrivate: true } })
  return privateTaskError(req, project, userId)
}

async function isActiveMember(workspaceId, userId) {
  const member = await prisma.workspaceMember.findUnique({
    where:  { workspaceId_userId: { workspaceId, userId } },
    select: { active: true },
  })
  return !!member?.active
}

function formatTodo(t) {
  return {
    id:          t.id,
    title:       t.title,
    ownerId:     t.ownerId,
    done:        t.done,
    completedAt: t.completedAt,
    order:       t.order,
    taskId:      t.taskId ?? null,
    task:        t.task ? { id: t.task.id, status: t.task.status, description: t.task.description } : null,
  }
}

function formatParticipant(p) {
  return {
    id:         p.id,
    userId:     p.userId,
    name:       p.user?.name,
    avatar:     p.user?.avatar,
    taskId:     p.taskId ?? null,
    taskStatus: p.task?.status ?? null,
  }
}

function formatMeeting(m) {
  return {
    id:           m.id,
    date:         m.date,
    title:        m.title,
    type:         m.type,
    notes:        m.notes,
    startedAt:    m.startedAt,
    endedAt:      m.endedAt,
    durationMins: m.durationMins,
    aiTranscript: m.aiTranscript ?? null,
    aiSummary:    m.aiSummary ?? null,
    running:      !!m.startedAt && !m.endedAt,
    started:      !!m.startedAt,
    createdAt:    m.createdAt,
    todos:        m.todos ? m.todos.map(formatTodo) : undefined,
    participants: m.participants ? m.participants.map(formatParticipant) : undefined,
  }
}

const TODO_INCLUDE = { task: { select: { id: true, status: true, description: true } } }
const MEETING_INCLUDE = {
  todos:        { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], include: TODO_INCLUDE },
  participants: { orderBy: { createdAt: 'asc' }, include: { user: { select: { id: true, name: true, avatar: true } }, task: { select: { status: true } } } },
}

// Carga una reunión del proyecto + su workspace para validar pertenencia.
async function loadMeeting(mid, projectId, workspaceId) {
  return prisma.projectMeeting.findFirst({
    where:   { id: Number(mid), projectId, workspaceId },
    include: MEETING_INCLUDE,
  })
}

// ─── MEETINGS ─────────────────────────────────────────────────────────────────

// GET /api/projects/:id/meetings — lista paginada (cualquier miembro del workspace).
// ?skip=&take= (default take=5, tope 100) — más recientes primero.
async function listMeetings(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })

    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0)
    const take = Math.min(Math.max(parseInt(req.query.take, 10) || DEFAULT_MEETINGS_PAGE_SIZE, 1), MAX_MEETINGS_PAGE_SIZE)

    const [members, total, meetings] = await Promise.all([
      getMembers(workspaceId, projectId),
      prisma.projectMeeting.count({ where: { projectId, workspaceId } }),
      prisma.projectMeeting.findMany({
        where:   { projectId, workspaceId },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        include: MEETING_INCLUDE,
        skip,
        take,
      }),
    ])

    res.json({ members, meetings: meetings.map(formatMeeting), total })
  } catch (err) { next(err) }
}

// POST /api/projects/:id/meetings — crea (date?, type?).
async function createMeeting(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const tz = req.workspace.timezone
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const { date, type, title } = req.body
    const d = date && DATE_RE.test(date) ? date : todayString(tz)
    const t = VALID_TYPE.includes(type) ? type : 'internal'
    const ti = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : null

    const meeting = await prisma.projectMeeting.create({
      data: { projectId, workspaceId, date: d, type: t, title: ti },
    })

    // El creador queda como participante por defecto (si es miembro activo del workspace).
    const creator = await prisma.workspaceMember.findUnique({
      where:  { workspaceId_userId: { workspaceId, userId: req.user.userId } },
      select: { active: true },
    })
    if (creator?.active) {
      try {
        await prisma.projectMeetingParticipant.create({
          data: { meetingId: meeting.id, workspaceId, userId: req.user.userId },
        })
      } catch (e) {
        if (e.code !== 'P2002') throw e // idempotente
      }
    }

    const fresh = await loadMeeting(meeting.id, projectId, workspaceId)
    res.status(201).json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// PATCH /api/projects/:id/meetings/:mid — edita (date?, type?, notes?).
async function updateMeeting(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await loadMeeting(req.params.mid, projectId, workspaceId)
    if (!existing) return res.status(404).json({ error: 'Reunión no encontrada' })

    const { date, type, notes, title } = req.body
    const data = {}
    if (date  !== undefined) {
      if (date && !DATE_RE.test(date)) return res.status(400).json({ error: 'date inválida (YYYY-MM-DD)' })
      data.date = date
    }
    if (title !== undefined) data.title = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : null
    if (type  !== undefined) {
      if (!VALID_TYPE.includes(type)) return res.status(400).json({ error: 'type inválido' })
      data.type = type
    }
    if (notes !== undefined) data.notes = notes?.trim() || null

    await prisma.projectMeeting.update({ where: { id: existing.id }, data })
    const fresh = await loadMeeting(existing.id, projectId, workspaceId)
    res.json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// DELETE /api/projects/:id/meetings/:mid
async function deleteMeeting(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await prisma.projectMeeting.findFirst({ where: { id: Number(req.params.mid), projectId, workspaceId } })
    if (!existing) return res.status(404).json({ error: 'Reunión no encontrada' })

    await prisma.projectMeeting.delete({ where: { id: existing.id } })
    res.json({ deleted: true })
  } catch (err) { next(err) }
}

// POST /api/projects/:id/meetings/:mid/start — arranca el cronómetro y, por cada
// participante, crea una Task IN_PROGRESS en el proyecto (su tiempo cuenta para el
// proyecto y aparece en Actividad). Bloquea si algún participante tiene una tarea en curso.
async function startMeeting(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const tz          = req.workspace.timezone
    const requesterId = req.user.userId
    const projectId   = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await loadMeeting(req.params.mid, projectId, workspaceId)
    if (!existing) return res.status(404).json({ error: 'Reunión no encontrada' })
    if (existing.startedAt && !existing.endedAt) return res.status(409).json({ error: 'La reunión ya está en curso' })
    if (existing.endedAt) return res.status(409).json({ error: 'La reunión ya fue finalizada' })

    try {
      await startMeetingParticipants(existing, existing.participants, { requesterId, workspaceId, tz })
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message })
      throw e
    }

    const fresh = await loadMeeting(existing.id, projectId, workspaceId)
    res.json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// POST /api/projects/:id/meetings/:mid/finish — frena el cronómetro, congela la
// duración y completa las tareas de los participantes (su tiempo se suma al proyecto).
async function finishMeeting(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await loadMeeting(req.params.mid, projectId, workspaceId)
    if (!existing) return res.status(404).json({ error: 'Reunión no encontrada' })
    if (!existing.startedAt) return res.status(400).json({ error: 'La reunión no fue iniciada' })
    if (existing.endedAt) return res.status(409).json({ error: 'La reunión ya fue finalizada' })

    await closeMeeting(existing, { actorName: req.user?.name || 'Alguien' })
    const fresh = await loadMeeting(existing.id, projectId, workspaceId)

    res.json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// ─── PARTICIPANTES ────────────────────────────────────────────────────────────

// POST /api/projects/:id/meetings/:mid/participants — agrega un participante.
// Solo antes de iniciar (una vez iniciada, el grupo queda fijo).
async function addParticipant(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const meeting = await prisma.projectMeeting.findFirst({ where: { id: Number(req.params.mid), projectId, workspaceId } })
    if (!meeting) return res.status(404).json({ error: 'Reunión no encontrada' })
    if (meeting.startedAt) return res.status(409).json({ error: 'No se pueden editar los participantes después de iniciar la reunión' })

    const userId = Number(req.body.userId)
    if (!userId) return res.status(400).json({ error: 'userId es requerido' })

    const member = await prisma.workspaceMember.findUnique({
      where:  { workspaceId_userId: { workspaceId, userId } },
      select: { active: true },
    })
    if (!member || !member.active) return res.status(400).json({ error: 'No es un miembro activo del workspace' })
    const privateErr = await assigneeError(req, projectId, userId)
    if (privateErr) return res.status(privateErr.status).json({ error: privateErr.error, code: privateErr.code })

    try {
      await prisma.projectMeetingParticipant.create({ data: { meetingId: meeting.id, workspaceId, userId } })
    } catch (e) {
      if (e.code !== 'P2002') throw e // ya estaba: idempotente
    }

    const fresh = await loadMeeting(meeting.id, projectId, workspaceId)
    res.status(201).json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// DELETE /api/projects/:id/meetings/:mid/participants/:uid — quita un participante.
async function removeParticipant(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const meeting = await prisma.projectMeeting.findFirst({ where: { id: Number(req.params.mid), projectId, workspaceId } })
    if (!meeting) return res.status(404).json({ error: 'Reunión no encontrada' })
    if (meeting.startedAt) return res.status(409).json({ error: 'No se pueden editar los participantes después de iniciar la reunión' })

    await prisma.projectMeetingParticipant.deleteMany({ where: { meetingId: meeting.id, userId: Number(req.params.uid) } })
    const fresh = await loadMeeting(meeting.id, projectId, workspaceId)
    res.json(formatMeeting(fresh))
  } catch (err) { next(err) }
}

// ─── TODOS ──────────────────────────────────────────────────────────────────

// POST /api/projects/:id/meetings/:mid/todos — agrega un to-do.
async function createTodo(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const meeting = await prisma.projectMeeting.findFirst({ where: { id: Number(req.params.mid), projectId, workspaceId } })
    if (!meeting) return res.status(404).json({ error: 'Reunión no encontrada' })

    const { title, ownerId } = req.body
    if (!title?.trim()) return res.status(400).json({ error: 'title es requerido' })
    if (ownerId) {
      const privateErr = await assigneeError(req, projectId, Number(ownerId))
      if (privateErr) return res.status(privateErr.status).json({ error: privateErr.error, code: privateErr.code })
    }

    const count = await prisma.projectMeetingTodo.count({ where: { meetingId: meeting.id } })
    let todo = await prisma.projectMeetingTodo.create({
      data: {
        meetingId: meeting.id,
        workspaceId,
        title:   title.trim().slice(0, 300),
        ownerId: ownerId ? Number(ownerId) : null,
        order:   count,
      },
      include: TODO_INCLUDE,
    })

    // Si la reunión ya terminó y el to-do nace con responsable, va directo al dashboard
    // (el envío normal ocurre al finalizar la reunión — esto cubre agregar tareas después).
    if (meeting.endedAt && todo.ownerId && await isActiveMember(workspaceId, todo.ownerId)) {
      await createDashboardTaskForTodo(todo, { projectId, workspaceId, tz: req.workspace.timezone, requesterId: req.user.userId })
      todo = await prisma.projectMeetingTodo.findUnique({ where: { id: todo.id }, include: TODO_INCLUDE })
    }

    res.status(201).json(formatTodo(todo))
  } catch (err) { next(err) }
}

// PATCH /api/projects/:id/meetings/:mid/todos/:tid — edita (title?, done?, ownerId?).
async function updateTodo(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await prisma.projectMeetingTodo.findFirst({
      where:   { id: Number(req.params.tid), workspaceId, meeting: { projectId } },
      include: { meeting: { select: { endedAt: true } } },
    })
    if (!existing) return res.status(404).json({ error: 'To-Do no encontrado' })

    const { title, done, ownerId } = req.body
    const data = {}
    if (title !== undefined) data.title = title.trim().slice(0, 300)
    if (done  !== undefined) {
      data.done        = Boolean(done)
      data.completedAt = done ? new Date() : null
    }

    let newOwnerId = existing.ownerId
    let ownerChanged = false
    if (ownerId !== undefined) {
      newOwnerId = ownerId ? Number(ownerId) : null
      if (newOwnerId !== existing.ownerId) { data.ownerId = newOwnerId; ownerChanged = true }
    }
    if (ownerChanged && newOwnerId) {
      const privateErr = await assigneeError(req, projectId, newOwnerId)
      if (privateErr) return res.status(privateErr.status).json({ error: privateErr.error, code: privateErr.code })
    }

    let todo = await prisma.projectMeetingTodo.update({ where: { id: existing.id }, data, include: TODO_INCLUDE })

    // La reunión ya finalizó: el dashboard se mantiene sincronizado con el responsable
    // del to-do en tiempo real (no solo en el momento del cierre de la reunión).
    if (ownerChanged && existing.meeting.endedAt) {
      todo = await syncDashboardOnOwnerChange(todo, {
        projectId, workspaceId, tz: req.workspace.timezone, requesterId: req.user.userId,
      })
    }

    res.json(formatTodo(todo))
  } catch (err) { next(err) }
}

// Mantiene la tarea del dashboard sincronizada cuando cambia el responsable de un
// to-do de una reunión ya finalizada:
// - Sin tarea todavía + nuevo responsable → la crea (mismo criterio que al cerrar la reunión).
// - Con tarea vinculada aún PENDING + cambia de responsable → la mueve al dashboard del nuevo.
// - Con tarea vinculada aún PENDING + se le saca el responsable → se descarta (vuelve a "sin enviar").
// - Tarea ya iniciada/completada → no se toca (no se pierde lo ya trabajado).
async function syncDashboardOnOwnerChange(todo, { projectId, workspaceId, tz, requesterId }) {
  if (!todo.taskId) {
    if (!todo.ownerId || !(await isActiveMember(workspaceId, todo.ownerId))) return todo
    await createDashboardTaskForTodo(todo, { projectId, workspaceId, tz, requesterId })
    return prisma.projectMeetingTodo.findUnique({ where: { id: todo.id }, include: TODO_INCLUDE })
  }

  const task = await prisma.task.findUnique({ where: { id: todo.taskId }, select: { id: true, status: true } })
  if (!task || task.status !== 'PENDING') return todo

  if (!todo.ownerId) {
    await prisma.task.delete({ where: { id: task.id } })
    return prisma.projectMeetingTodo.findUnique({ where: { id: todo.id }, include: TODO_INCLUDE })
  }

  if (!(await isActiveMember(workspaceId, todo.ownerId))) return todo

  const workDay = await ensureWorkDay(todo.ownerId, workspaceId, todayString(tz))
  await prisma.task.update({ where: { id: task.id }, data: { userId: todo.ownerId, workDayId: workDay.id } })
  if (todo.ownerId !== requesterId) {
    const desc = todo.title.length > 60 ? todo.title.slice(0, 57) + '...' : todo.title
    await prisma.notification.create({
      data: {
        userId: todo.ownerId, actorId: requesterId, taskId: task.id, projectId, workspaceId,
        type: 'TASK_MENTION', message: `te reasignaron una tarea de una reunión: "${desc}"`,
      },
    })
  }
  return todo
}

// DELETE /api/projects/:id/meetings/:mid/todos/:tid
async function deleteTodo(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const existing = await prisma.projectMeetingTodo.findFirst({
      where: { id: Number(req.params.tid), workspaceId, meeting: { projectId } },
    })
    if (!existing) return res.status(404).json({ error: 'To-Do no encontrado' })

    await prisma.projectMeetingTodo.delete({ where: { id: existing.id } })
    res.json({ deleted: true })
  } catch (err) { next(err) }
}

// ─── RESUMEN AUTOMÁTICO (prototipo) ──────────────────────────────────────────
// Transcribe el audio grabado en el navegador durante la reunión con Whisper (Groq con
// rotación de claves, OpenAI de respaldo — ver services/transcription.service.js) y
// lo resume con Claude. Se guarda en la propia reunión (aiTranscript/aiSummary) para
// no perderse al recargar — separado a propósito de las notas manuales (`notes`).
// Tope por request: 25 MB en OpenAI y en el plan gratuito de Groq (el pago acepta
// 100 MB). Se usa el menor para que funcione con cualquiera de los dos.
const AUDIO_MAX_BYTES = 24 * 1024 * 1024

// GET — ¿se puede transcribir ahora? El frontend lo usa para mostrar u ocultar el
// botón "Grabar" (ver services/transcription.service.js). No depende del proyecto:
// el estado es de la cuenta de OpenAI de la plataforma.
async function getTranscriptionAvailability(req, res, next) {
  try {
    res.json(await getTranscriptionStatus())
  } catch (err) { next(err) }
}

async function transcribeMeetingTest(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) return res.status(403).json({ error: 'No tenés acceso a este proyecto' })

    const meeting = await prisma.projectMeeting.findFirst({ where: { id: Number(req.params.mid), projectId, workspaceId } })
    if (!meeting) return res.status(404).json({ error: 'Reunión no encontrada' })

    if (!req.file) return res.status(400).json({ error: 'Falta el audio' })
    if (req.file.size > AUDIO_MAX_BYTES) return res.status(413).json({ error: 'El audio es demasiado largo/pesado para transcribir de una sola vez (tope: 25 MB). Probá grabar menos tiempo.' })

    let transcription
    try {
      transcription = await transcribeAudio(req.file.buffer, req.file.originalname || 'audio.webm', { language: 'es' })
    } catch (err) {
      // Todas las claves sin saldo, inválidas o sin configurar: el estado queda
      // marcado (el botón se oculta) y se responde algo legible en vez del error
      // crudo del proveedor.
      if (err.transcriptionCode === 'TRANSCRIPTION_UNAVAILABLE') {
        const why = {
          no_credits:     'el servicio se quedó sin crédito',
          invalid_key:    'la clave del servicio no es válida',
          not_configured: 'no está configurada en el servidor',
        }[err.reason] || 'el servicio no responde'
        return res.status(503).json({ error: `La transcripción no está disponible ahora (${why}). Descargá el audio para no perderlo.`, code: 'TRANSCRIPTION_UNAVAILABLE' })
      }
      // Alguna clave topada por el límite del plan (y ninguna otra pudo): pasajero,
      // el botón sigue visible y el componente ofrece reintentar con el mismo audio.
      if (err.transcriptionCode === 'TRANSCRIPTION_RATE_LIMITED') {
        return res.status(429).json({ error: 'Se alcanzó el límite de uso del servicio de transcripción. Probá de nuevo en un rato con "Reintentar" (y descargá el audio por las dudas).', code: 'TRANSCRIPTION_RATE_LIMITED' })
      }
      throw err
    }
    const transcript = (transcription.text || '').trim()
    if (!transcript) return res.json({ transcript: '', summary: null })

    const msg = await createMessage(
      {
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 800,
        messages: [{
          role: 'user',
          content: `Esta es la transcripción de una reunión de equipo (puede tener errores de transcripción, corregilos por contexto si es obvio). Resumila en español rioplatense.

TRANSCRIPCIÓN:
"""
${transcript}
"""

Respondé SOLO con un JSON válido, sin markdown ni texto adicional:
{
  "resumen": "2-4 oraciones con lo esencial de la reunión",
  "temas": ["tema tratado 1", "tema tratado 2"],
  "decisiones": ["decisión o acuerdo tomado, si hubo"],
  "pendientes": ["compromiso o tarea mencionada, con responsable si se nombró"]
}
Si una lista no aplica (ej: no hubo decisiones), devolvela vacía [].`,
        }],
      },
      { workspaceId, userId: req.user.userId, source: 'meetingTranscribeTest' },
    )

    const textBlock = msg.content.find(b => b.type === 'text')
    const parsed = parseAIJson(textBlock?.text ?? '')
    const summary = {
      resumen:     typeof parsed.resumen === 'string' ? parsed.resumen : '',
      temas:       Array.isArray(parsed.temas) ? parsed.temas : [],
      decisiones:  Array.isArray(parsed.decisiones) ? parsed.decisiones : [],
      pendientes:  Array.isArray(parsed.pendientes) ? parsed.pendientes : [],
    }

    await prisma.projectMeeting.update({
      where: { id: meeting.id },
      data:  { aiTranscript: transcript, aiSummary: summary },
    })

    res.json({ transcript, summary })
  } catch (err) { next(err) }
}

module.exports = {
  listMeetings, createMeeting, updateMeeting, deleteMeeting, startMeeting, finishMeeting,
  addParticipant, removeParticipant,
  createTodo, updateTodo, deleteTodo,
  transcribeMeetingTest, getTranscriptionAvailability,
}
