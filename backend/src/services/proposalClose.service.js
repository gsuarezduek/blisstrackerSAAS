// Cierre automático de propuestas sin respuesta — cron diario de las 7:50 en src/index.js.
// Tres días antes avisa al responsable; si nadie hace nada, pasa el lead a Perdido
// ("Sin respuesta") y lo archiva. Cuándo toca cada cosa lo decide closePlan
// (lib/proposalFollowup.js). Reglas en docs/claude/ventas.md.
//
// Idempotente: cada paso reclama el lead con un updateMany condicionado, así que correr
// dos veces no repite avisos ni pisa a alguien que justo marcó "Respondió".
const prisma = require('../lib/prisma')
const { todayString } = require('../utils/dates')
const { enabledWorkspaceIds } = require('../lib/featureFlags')
const { statusMeta } = require('../lib/salesCatalog')
const { followupConfigOf, closePlan, addDays, EXTEND_DAYS } = require('../lib/proposalFollowup')
const { logLeadEvent } = require('../controllers/ventas/_shared')
const { NO_FOLLOWUP } = require('./proposalFollowup.service')

const REASON = 'Sin respuesta'

const shortDate = ymd => `${Number(ymd.slice(8))}/${Number(ymd.slice(5, 7))}`

function planFor(lead, workspace) {
  const tz = workspace.timezone
  return closePlan({ lead, config: followupConfigOf(workspace), today: todayString(tz), tz })
}

/** El lead con `proposalClose`: cuándo se cierra solo, para la ficha. Necesita `actions`. */
function withClosePlan(lead, workspace) {
  const plan = planFor(lead, workspace)
  return { ...lead, proposalClose: plan && { date: plan.date, waitingFor: plan.waitingFor } }
}

// Al responsable; si no hay o ya no está en el equipo, a los admins: alguien se tiene que enterar.
async function recipientsFor(lead) {
  const active = { workspaceId: lead.workspaceId, active: true }
  const owner = lead.ownerId && await prisma.workspaceMember.findFirst({ where: { ...active, userId: lead.ownerId }, select: { userId: true } })
  if (owner) return [owner.userId]
  const admins = await prisma.workspaceMember.findMany({ where: { ...active, role: { in: ['admin', 'owner'] } }, select: { userId: true } })
  return admins.map(m => m.userId)
}

// Cambia el lead solo si sigue igual a como se leyó, y avisa en la misma transacción:
// si el aviso falla, el cambio tampoco queda.
async function claimAndNotify({ lead, data, type, message }) {
  const userIds = await recipientsFor(lead)
  return prisma.$transaction(async tx => {
    const { count } = await tx.lead.updateMany({
      where: {
        id: lead.id, status: 'propuesta', archived: false, proposalRepliedAt: null,
        proposalFollowupStartedAt: lead.proposalFollowupStartedAt, proposalCloseWarnedAt: lead.proposalCloseWarnedAt,
      },
      data,
    })
    if (count === 0) return false
    await tx.notification.updateMany({ where: { leadId: lead.id, type: 'PROPOSAL_CLOSING', read: false }, data: { read: true } })
    await tx.notification.createMany({
      data: userIds.map(userId => ({ userId, actorId: null, workspaceId: lead.workspaceId, leadId: lead.id, type, message })),
    })
    return true
  })
}

function warn(lead, plan) {
  const name = lead.company.name
  return claimAndNotify({
    lead, type: 'PROPOSAL_CLOSING', data: { proposalCloseWarnedAt: new Date() },
    message: plan.waitingFor === 'followup'
      ? `La propuesta de ${name} sigue sin respuesta y tiene un seguimiento vencido. No se cierra hasta que lo resuelvas`
      : `La propuesta de ${name} se cierra sola el ${shortDate(plan.date)} si no hay respuesta. Desde el lead le podés dar más tiempo`,
  })
}

async function close(lead) {
  const now = new Date()
  const closed = await claimAndNotify({
    lead, type: 'PROPOSAL_CLOSED',
    data: {
      ...NO_FOLLOWUP, status: 'perdido', lostAt: now, wonAt: null, lostReason: REASON,
      archived: true, archivedAt: now, archivedReason: REASON,
    },
    message: `La propuesta de ${lead.company.name} se cerró por falta de respuesta: quedó en Perdido y archivada`,
  })
  if (!closed) return false
  const event = { workspaceId: lead.workspaceId, leadId: lead.id, userId: null }
  await logLeadEvent({
    ...event, type: 'status_changed', meta: { from: 'propuesta', to: 'perdido', auto: true },
    content: `cambió el estado a "${statusMeta('perdido').label}": no hubo respuesta a la propuesta`,
  })
  await logLeadEvent({ ...event, type: 'archived', content: 'archivó el lead' })
  return true
}

async function runWorkspaceProposalClose(workspace) {
  const result = { warned: 0, closed: 0 }
  const { enabled, closeDay } = followupConfigOf(workspace)
  if (!enabled || closeDay === null) return result

  const leads = await prisma.lead.findMany({
    where: {
      workspaceId: workspace.id, status: 'propuesta', archived: false,
      proposalFollowupStartedAt: { not: null }, proposalRepliedAt: null,
    },
    include: {
      company: { select: { name: true } },
      actions: { select: { status: true, dueAt: true, doneAt: true, followupDay: true } },
    },
  })
  for (const lead of leads) {
    try {
      const plan = planFor(lead, workspace)
      if (plan?.step === 'warn') { if (await warn(lead, plan)) result.warned++ }
      else if (plan?.step === 'close') { if (await close(lead)) result.closed++ }
      else if (plan?.step === 'wait' && lead.proposalCloseWarnedAt) {
        // El cierre se corrió: el aviso ya no vale y va a haber otro.
        await prisma.lead.updateMany({
          where: { id: lead.id, proposalCloseWarnedAt: lead.proposalCloseWarnedAt }, data: { proposalCloseWarnedAt: null },
        })
      }
    } catch (err) {
      console.error(`[ProposalClose] lead ${lead.id}:`, err.message)
    }
  }
  return result
}

async function runAllProposalClose() {
  const ids = await enabledWorkspaceIds('ventas')
  if (ids.size === 0) return
  const workspaces = await prisma.workspace.findMany({
    where: { id: { in: [...ids] } }, select: { id: true, name: true, timezone: true, salesProposalFollowup: true },
  })
  for (const ws of workspaces) {
    try {
      const { warned, closed } = await runWorkspaceProposalClose(ws)
      if (warned || closed) console.log(`[ProposalClose] ${ws.name}: ${warned} aviso(s), ${closed} cierre(s)`)
    } catch (err) {
      console.error(`[ProposalClose] workspace ${ws.id}:`, err.message)
    }
  }
}

/** Más tiempo antes del cierre. Devuelve la fecha nueva, o null si el lead no se iba a cerrar solo. */
async function extendClose({ workspace, lead, userId }) {
  const plan = planFor(lead, workspace)
  if (!plan) return null
  const today = todayString(workspace.timezone)
  const date = addDays(plan.date > today ? plan.date : today, EXTEND_DAYS)
  await prisma.lead.update({
    where: { id: lead.id },
    data: { proposalExtendedTo: new Date(`${date}T12:00:00Z`), proposalCloseWarnedAt: null },
  })
  await logLeadEvent({
    workspaceId: workspace.id, leadId: lead.id, userId, type: 'proposal_extended',
    content: `le dio más tiempo a la propuesta: sin respuesta, se cierra el ${shortDate(date)}`,
  })
  return date
}

module.exports = { runAllProposalClose, runWorkspaceProposalClose, extendClose, withClosePlan }
