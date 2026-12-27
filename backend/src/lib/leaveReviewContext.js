const prisma = require('./prisma')
const { activeMemberUserWhere } = require('./assertActiveMember')
const { countVacationDays } = require('./vacationDays')
const { balanceFieldFor, unitFor } = require('./benefitBanks')

/**
 * Lo que hay que saber para aprobar una solicitud desde el panel de notificaciones: cómo
 * queda el saldo, quién más está de licencia esos días y qué escribió la persona. Es lo
 * mismo que muestra la cola de RRHH (`buildApprovalItems` en pages/rrhh/approvals.jsx):
 * sin esto, el botón "Aprobar" sería a ciegas.
 *
 * @param {{ id: number, vacationCalendarDays?: boolean }} workspace
 * @param {any[]} leaves — VacationRequest pendientes
 * @param {any[]} benefits — BenefitBankRequest pendientes
 * @returns {Promise<{ leave: Map<number, object>, benefit: Map<number, object> }>}
 */
async function leaveReviewContext(workspace, leaves, benefits) {
  const out = { leave: new Map(), benefit: new Map() }
  if (leaves.length === 0 && benefits.length === 0) return out

  const userIds = [...new Set([...leaves, ...benefits].map(r => r.userId))]
  const [members, approved] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: { workspaceId: workspace.id, userId: { in: userIds } },
      select: { userId: true, vacationDays: true, freeHoursBalance: true, homeDaysBalance: true },
    }),
    leaves.length === 0 ? [] : prisma.vacationRequest.findMany({
      where: {
        workspaceId: workspace.id, status: 'approved',
        user: activeMemberUserWhere(workspace.id),
        OR: leaves.map(r => ({ userId: { not: r.userId }, startDate: { lte: r.endDate }, endDate: { gte: r.startDate } })),
      },
      select: { userId: true, startDate: true, endDate: true, user: { select: { name: true } } },
    }),
  ])
  const memberOf = new Map(members.map(m => [m.userId, m]))
  const balance = (from, spent, unit) => (from == null ? null : { from, to: from - spent, unit })

  for (const r of leaves) {
    const days = countVacationDays(r.startDate, r.endDate, !!workspace.vacationCalendarDays)
    out.leave.set(r.id, {
      // Solo las vacaciones descuentan saldo.
      balance: r.type === 'vacaciones' ? balance(memberOf.get(r.userId)?.vacationDays, days, 'días de vacaciones') : null,
      overlaps: [...new Set(approved
        .filter(o => o.userId !== r.userId && o.startDate <= r.endDate && o.endDate >= r.startDate)
        .map(o => o.user.name))],
      note: r.observation || null,
    })
  }
  for (const r of benefits) {
    out.benefit.set(r.id, {
      balance: balance(memberOf.get(r.userId)?.[balanceFieldFor(r.bank)], r.amount, unitFor(r.bank)),
      overlaps: [],
      note: r.reason || null,
    })
  }
  return out
}

module.exports = { leaveReviewContext }
