const prisma = require('../../lib/prisma')
const { logFinanceAudit } = require('../../lib/financeAudit')
const { parseDate, resolveAndApplyTaxes, businessError } = require('./_shared')

const CHECK_INCLUDE = {
  movement: {
    include: {
      item:    { select: { id: true, name: true, tracksAccount: true } },
      account: { select: { id: true, name: true, currency: true } },
      invoice: { select: { id: true, number: true } },
    },
  },
  creditedAccount: { select: { id: true, name: true } },
}

// GET /api/finanzas/checks?status=pending — "Cheques en cartera" (sección 4.2)
async function listChecks(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { status } = req.query
    const where = { workspaceId, deletedAt: null }
    if (status) where.status = status
    const checks = await prisma.financeCheck.findMany({ where, orderBy: { estimatedCollectionDate: 'asc' }, include: CHECK_INCLUDE })
    res.json(await attachPaymentGroups(workspaceId, checks))
  } catch (err) { next(err) }
}

// Un pago entregado en varios cheques: a cada cheque de un grupo le suma
// `paymentGroupChecks` (todos los del grupo, él incluido, en el orden en que se
// cargaron, con su estado) — así la lista dice "cheque 2 de 3" aunque los otros
// ya estén acreditados o rechazados y no aparezcan en el filtro pedido.
async function attachPaymentGroups(workspaceId, checks) {
  const groups = [...new Set(checks.map(c => c.paymentGroup).filter(Boolean))]
  if (groups.length === 0) return checks
  const siblings = await prisma.financeCheck.findMany({
    where: { workspaceId, deletedAt: null, paymentGroup: { in: groups } },
    orderBy: { id: 'asc' },
    select: {
      id: true, number: true, status: true, paymentGroup: true, estimatedCollectionDate: true,
      movement: { select: { amount: true, account: { select: { currency: true } } } },
    },
  })
  const byGroup = new Map()
  for (const s of siblings) {
    if (!byGroup.has(s.paymentGroup)) byGroup.set(s.paymentGroup, [])
    byGroup.get(s.paymentGroup).push({
      id: s.id, number: s.number, status: s.status, estimatedCollectionDate: s.estimatedCollectionDate,
      amount: s.movement.amount, currency: s.movement.account?.currency || null,
    })
  }
  return checks.map(c => (c.paymentGroup && byGroup.has(c.paymentGroup) ? { ...c, paymentGroupChecks: byGroup.get(c.paymentGroup) } : c))
}

// PATCH /api/finanzas/checks/:id/credit — sección 4.8 "Acreditar cheque". Recién
// acá se confirma fecha real + cuenta + impuestos (3.4). El movimiento original
// se actualiza a esa fecha/cuenta (en vez de mantener la fecha de recepción),
// así el cálculo de "disponible" (balances.controller.js) no necesita lógica
// especial para cheques: un movimiento sin cheque pendiente simplemente cuenta.
async function creditCheck(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const { creditedAt, creditedAccountId, taxIds } = req.body

    const check = await prisma.financeCheck.findFirst({ where: { id, workspaceId }, include: { movement: { include: { account: { select: { currency: true } } } } } })
    if (!check) return res.status(404).json({ error: 'Cheque no encontrado' })
    if (check.status !== 'pending') return res.status(409).json({ error: 'Este cheque ya fue acreditado o rechazado' })

    const parsedDate = parseDate(creditedAt)
    if (!parsedDate) return res.status(400).json({ error: 'Fecha de acreditación inválida' })
    if (!Number.isInteger(creditedAccountId)) return res.status(400).json({ error: 'Elegí en qué cuenta se acreditó' })
    const account = await prisma.financeAccount.findFirst({ where: { id: creditedAccountId, workspaceId } })
    if (!account) return res.status(400).json({ error: 'Cuenta no encontrada' })
    // El monto del cheque está en la moneda de la cuenta donde se cargó (y, si
    // paga una factura de otra moneda, lo que cancela se calculó desde ahí).
    const checkCurrency = check.movement.account?.currency
    if (checkCurrency && account.currency !== checkCurrency) {
      return res.status(400).json({ error: `El cheque es en ${checkCurrency}: acreditalo en una cuenta en ${checkCurrency}` })
    }

    const cleanTaxIds = Array.isArray(taxIds) ? [...new Set(taxIds.filter(Number.isInteger))] : []

    await prisma.$transaction(async (tx) => {
      // Primero el cambio de estado, condicionado a que siga pendiente: con doble clic
      // los dos pedidos pasaban el chequeo de arriba y cargaban los impuestos dos veces.
      const { count } = await tx.financeCheck.updateMany({ where: { id, status: 'pending' }, data: { status: 'credited', creditedAt: parsedDate, creditedAccountId } })
      if (!count) throw businessError(409, 'Este cheque ya fue acreditado o rechazado')
      await tx.financeMovement.update({ where: { id: check.movementId }, data: { date: parsedDate, accountId: creditedAccountId } })
      if (cleanTaxIds.length > 0) {
        await resolveAndApplyTaxes(tx, {
          workspaceId, accountId: creditedAccountId, taxIds: cleanTaxIds, baseAmount: check.movement.amount, currency: account.currency,
          date: parsedDate, itemId: check.movement.itemId, movementId: check.movementId,
        })
      }
    })

    await logFinanceAudit({
      workspaceId, entityType: 'check', entityId: id, action: 'update', userId: req.user.userId,
      summary: `Acreditó el cheque N° ${check.number} en "${account.name}"`,
    })

    const full = await prisma.financeCheck.findUnique({ where: { id }, include: CHECK_INCLUDE })
    res.json(full)
  } catch (err) { next(err) }
}

// PATCH /api/finanzas/checks/:id/reject — sección 3.4: soft-delete del
// movimiento origen (restaura el saldo del cliente y se desaplica de la
// factura automáticamente, vía el filtro deletedAt:null que ya usan todas las
// queries de saldo/factura — no hace falta lógica extra acá). La tarea
// "Resolver cheque rechazado" la genera el motor de reglas on-demand de
// Pendientes (Etapa 8), no se crea acá.
async function rejectCheck(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const check = await prisma.financeCheck.findFirst({ where: { id, workspaceId }, include: { movement: { include: { item: true } } } })
    if (!check) return res.status(404).json({ error: 'Cheque no encontrado' })
    if (check.status !== 'pending') return res.status(409).json({ error: 'Este cheque ya fue acreditado o rechazado' })

    const now = new Date()
    await prisma.$transaction(async (tx) => {
      // Condicionado a que siga pendiente (mismo motivo que al acreditar).
      const { count } = await tx.financeCheck.updateMany({ where: { id, status: 'pending' }, data: { status: 'rejected', rejectedAt: now } })
      if (!count) throw businessError(409, 'Este cheque ya fue acreditado o rechazado')
      await tx.financeMovement.update({ where: { id: check.movementId }, data: { deletedAt: now, deletedById: req.user.userId } })
    })

    await logFinanceAudit({
      workspaceId, entityType: 'check', entityId: id, action: 'update', userId: req.user.userId,
      summary: `Rechazó el cheque N° ${check.number} de ${check.movement.item?.name || '—'}`,
    })

    const full = await prisma.financeCheck.findUnique({ where: { id }, include: CHECK_INCLUDE })
    res.json(full)
  } catch (err) { next(err) }
}

module.exports = { listChecks, creditCheck, rejectCheck, CHECK_INCLUDE }
