// Seguimiento de propuestas sin respuesta. Mientras un lead está en "propuesta" y el
// cliente no contestó, se le crea al responsable una próxima acción por vez (los días
// de la config del workspace). Reglas y casos borde en docs/claude/ventas.md.
//
// Las funciones que acompañan a otro cambio (estado, responsable, archivar…) son
// best-effort: el cambio ya se guardó y un fallo acá no tiene que devolver un error.
const prisma = require('../lib/prisma')
const { todayString } = require('../utils/dates')
const { followupConfigOf, nextFollowup } = require('../lib/proposalFollowup')
const { logLeadEvent } = require('../controllers/ventas/_shared')
const { createTaskForAction } = require('./leadActionTask.service')

const STATUS = 'propuesta'
const NO_FOLLOWUP = {
  proposalFollowupStartedAt: null, proposalRepliedAt: null, proposalCloseWarnedAt: null, proposalExtendedTo: null,
}

function startedFollowup() {
  return { ...NO_FOLLOWUP, proposalFollowupStartedAt: new Date() }
}

async function bestEffort(label, fn) {
  try { return await fn() }
  catch (err) { console.error(`[ventas] seguimiento de propuesta (${label}):`, err.message); return null }
}

async function createFollowupAction({ req, lead, ownerId, day, dueAt }) {
  const workspaceId = req.workspace.id
  const requesterId = req.user.userId
  const action = await prisma.leadAction.create({
    data: {
      workspaceId, leadId: lead.id, ownerId, dueAt, followupDay: day,
      title: `Seguimiento de la propuesta (día ${day})`,
      createdById: requesterId,
    },
  })
  const task = await bestEffort('tarea', () => createTaskForAction({
    req, workspaceId, tz: req.workspace.timezone, lead, action, requesterId,
  }))
  if (task) await prisma.leadAction.update({ where: { id: action.id }, data: { taskId: task.id } })
  return action
}

/**
 * Crea el próximo seguimiento del lead, si corresponde. `afterDay` = el que se acaba
 * de resolver o saltear (0 = recién arranca). Nunca deja dos pendientes a la vez.
 */
function scheduleNext({ req, leadId, afterDay = 0 }) {
  return bestEffort('programar', async () => {
    const { enabled, days } = followupConfigOf(req.workspace)
    if (!enabled) return null
    const lead = await prisma.lead.findFirst({
      where: { id: leadId, workspaceId: req.workspace.id },
      include: { company: { select: { name: true } } },
    })
    if (!lead || lead.status !== STATUS || lead.archived || !lead.ownerId) return null
    if (!lead.proposalFollowupStartedAt || lead.proposalRepliedAt) return null

    const pending = await prisma.leadAction.findFirst({
      where: { leadId: lead.id, status: 'pending', followupDay: { not: null } }, select: { id: true },
    })
    if (pending) return null

    const tz = req.workspace.timezone
    const next = nextFollowup({
      days, afterDay,
      startDate: lead.proposalFollowupStartedAt.toLocaleDateString('en-CA', { timeZone: tz }),
      today: todayString(tz),
    })
    if (!next) return null
    // Mediodía UTC, como toda fecha "solo día" de Ventas (parseDate en leads.controller).
    return createFollowupAction({
      req, lead, ownerId: lead.ownerId, day: next.day, dueAt: new Date(`${next.date}T12:00:00Z`),
    })
  })
}

/**
 * Saca los seguimientos automáticos pendientes de esos leads, con su tarea. Una tarea
 * que la persona ya tocó (tiempo, comentarios, adjuntos, subtareas) no se borra.
 */
function clearPending(leadIds) {
  return bestEffort('limpiar', async () => {
    const actions = await prisma.leadAction.findMany({
      where: { leadId: { in: leadIds }, status: 'pending', followupDay: { not: null } },
      select: { id: true, taskId: true },
    })
    if (actions.length === 0) return
    await prisma.leadAction.deleteMany({ where: { id: { in: actions.map(a => a.id) } } })

    const taskIds = actions.map(a => a.taskId).filter(Boolean)
    if (taskIds.length === 0) return
    const untouched = await prisma.task.findMany({
      where: {
        id: { in: taskIds }, status: 'PENDING', startedAt: null,
        sessions: { none: {} }, comments: { none: {} }, files: { none: {} }, checklist: { none: {} },
      },
      select: { id: true },
    })
    if (untouched.length === 0) return
    const ids = untouched.map(t => t.id)
    // Notification no tiene cascade sobre Task.
    await prisma.$transaction([
      prisma.notification.deleteMany({ where: { taskId: { in: ids } } }),
      prisma.task.deleteMany({ where: { id: { in: ids } } }),
    ])
  })
}

/** Cambió el responsable: el seguimiento pendiente pasa a la persona nueva, misma fecha. */
function reassign({ req, lead, ownerId }) {
  return bestEffort('reasignar', async () => {
    const pending = await prisma.leadAction.findFirst({
      where: { leadId: lead.id, status: 'pending', followupDay: { not: null } },
      select: { followupDay: true, dueAt: true },
    })
    if (!pending) return
    await clearPending([lead.id])
    await createFollowupAction({ req, lead, ownerId, day: pending.followupDay, dueAt: pending.dueAt })
  })
}

/** Alguien del equipo marcó que el cliente respondió: se corta. false = no había nada que cortar. */
async function markReplied({ workspaceId, leadId, userId }) {
  const { count } = await prisma.lead.updateMany({
    where: {
      id: leadId, workspaceId, status: STATUS,
      proposalFollowupStartedAt: { not: null }, proposalRepliedAt: null,
    },
    data: { proposalRepliedAt: new Date(), proposalCloseWarnedAt: null },
  })
  if (count === 0) return false
  await clearPending([leadId])
  await logLeadEvent({
    workspaceId, leadId, userId, type: 'proposal_replied',
    content: 'marcó que el cliente respondió: se corta el seguimiento de la propuesta',
  })
  return true
}

/**
 * El cliente escribió por WhatsApp: se vuelve a contar desde hoy. No se corta, porque un
 * "recibido, gracias" no es una respuesta a la propuesta y la dejaría sin seguimiento.
 * A lo sumo una vez por día: una charla de veinte mensajes no rehace la tarea veinte veces.
 * Viene de un webhook, sin `req`: actúa en nombre del responsable del lead.
 */
function restartFromMessage({ workspaceId, leadId }) {
  return bestEffort('mensaje de WhatsApp', async () => {
    const lead = await prisma.lead.findFirst({
      where: {
        id: leadId, workspaceId, status: STATUS, archived: false,
        proposalFollowupStartedAt: { not: null }, proposalRepliedAt: null,
      },
      select: { id: true, ownerId: true, proposalFollowupStartedAt: true },
    })
    if (!lead?.ownerId) return false

    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId }, select: { id: true, timezone: true, salesProposalFollowup: true },
    })
    const startedOn = lead.proposalFollowupStartedAt.toLocaleDateString('en-CA', { timeZone: workspace.timezone })
    if (startedOn === todayString(workspace.timezone)) return false

    // Condicionado a la fecha leída: de dos mensajes simultáneos, uno solo reinicia.
    const { count } = await prisma.lead.updateMany({
      where: { id: lead.id, proposalFollowupStartedAt: lead.proposalFollowupStartedAt, proposalRepliedAt: null },
      data: startedFollowup(),
    })
    if (count === 0) return false

    const workspaceMember = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: lead.ownerId } }, select: { role: true },
    })
    await clearPending([lead.id])
    await scheduleNext({ req: { workspace, workspaceMember, user: { userId: lead.ownerId } }, leadId: lead.id })
    await logLeadEvent({
      workspaceId, leadId: lead.id, userId: null, type: 'proposal_followup_started',
      content: 'volvió a contar el seguimiento de la propuesta desde hoy: el cliente escribió por WhatsApp',
    })
    return true
  })
}

/** Vuelve a contar desde hoy (el cliente había respondido y se volvió a enfriar). */
async function restart({ req, lead }) {
  await clearPending([lead.id])
  await prisma.lead.update({ where: { id: lead.id }, data: startedFollowup() })
  await scheduleNext({ req, leadId: lead.id })
  await logLeadEvent({
    workspaceId: req.workspace.id, leadId: lead.id, userId: req.user.userId,
    type: 'proposal_followup_started', content: 'retomó el seguimiento de la propuesta',
  })
}

/**
 * Se prendió la config: los leads que ya estaban en Propuesta arrancan hoy, no desde
 * que entraron. Sin responsable no arrancan hasta que se les asigne uno.
 */
async function startExisting(req) {
  const where = {
    workspaceId: req.workspace.id, status: STATUS, archived: false, proposalFollowupStartedAt: null,
  }
  const [leads, withoutOwner] = await Promise.all([
    prisma.lead.findMany({ where: { ...where, ownerId: { not: null } }, select: { id: true } }),
    prisma.lead.count({ where: { ...where, ownerId: null } }),
  ])
  if (leads.length) {
    await prisma.lead.updateMany({ where: { id: { in: leads.map(l => l.id) } }, data: startedFollowup() })
    for (const l of leads) await scheduleNext({ req, leadId: l.id })
  }
  return { started: leads.length, withoutOwner }
}

/** Se apagó la config: no queda ningún seguimiento automático pendiente. */
async function stopAll(workspaceId) {
  const leads = await prisma.lead.findMany({
    where: { workspaceId, proposalFollowupStartedAt: { not: null } }, select: { id: true },
  })
  if (leads.length === 0) return
  const ids = leads.map(l => l.id)
  await clearPending(ids)
  await prisma.lead.updateMany({ where: { id: { in: ids } }, data: NO_FOLLOWUP })
}

module.exports = {
  NO_FOLLOWUP, startedFollowup, scheduleNext, clearPending, reassign, markReplied, restartFromMessage, restart, startExisting, stopAll,
}
