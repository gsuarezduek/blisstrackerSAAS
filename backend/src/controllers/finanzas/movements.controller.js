const { randomUUID } = require('crypto')
const prisma = require('../../lib/prisma')
const { logFinanceAudit } = require('../../lib/financeAudit')
const { toDecimal, appliedAmount, sumApplied, sumCredited, roundForCurrency, splitProportionally, COLLECTION_SELECT, CREDIT_NOTES_INCLUDE } = require('../../lib/financeMoney')
const { isValidMovementType, isValidPaymentMethod, isValidAccountApplication } = require('../../lib/financeCatalog')
const { resolveAndApplyTaxes, businessError, parseDate } = require('./_shared')
const { recomputeTeamPaid } = require('../../lib/financeExtras')
const { buildTextSearchFilters } = require('../../lib/textSearch')

const MOVEMENT_INCLUDE = {
  item:      { select: { id: true, name: true, tracksAccount: true } },
  category:  { select: { id: true, name: true, type: true } },
  account:   { select: { id: true, name: true, currency: true } },
  invoice:   { select: { id: true, number: true, currency: true } },
  createdBy: { select: { id: true, name: true, avatar: true } },
  check:    true,
  taxes:    { include: { tax: { select: { id: true, name: true } } } },
  childMovements: {
    include: {
      category: { select: { id: true, name: true } },
      generatedForTax: { select: { id: true, name: true, percentage: true } },
    },
  },
}

/** Lo ya cobrado de una factura (en su moneda), sin contar `excludeMovementId`. */
async function invoiceCollected(invoiceId, excludeMovementId) {
  const collections = await prisma.financeMovement.findMany({
    where: { invoiceId, deletedAt: null, ...(excludeMovementId ? { id: { not: excludeMovementId } } : {}) },
    select: COLLECTION_SELECT,
  })
  return sumApplied(collections)
}

/**
 * Valida y resuelve los campos de un movimiento (item/categoría/cuenta/monto/
 * forma de cobro/aplicación a cuenta) — compartido por create y update, que
 * arman `fields` combinando el body nuevo con lo existente (en update, un
 * campo no enviado conserva su valor actual). Lanza `businessError` (400) si
 * algo no valida; nunca escribe en DB.
 */
async function resolveMovementFields(workspaceId, fields, { excludeMovementId, keptInvoiceId } = {}) {
  const { type, itemId, categoryId, accountId, amount, paymentMethod, accountApplication, invoiceId, check, withholdingAmount, invoiceAppliedAmount } = fields

  if (!isValidMovementType(type)) throw businessError(400, 'Tipo inválido')
  if (!Number.isInteger(itemId)) throw businessError(400, 'Item requerido')
  if (!Number.isInteger(categoryId)) throw businessError(400, 'Categoría requerida')
  if (!Number.isInteger(accountId)) throw businessError(400, 'Cuenta requerida')

  let amountDecimal
  try { amountDecimal = toDecimal(amount) } catch { throw businessError(400, 'Monto inválido') }
  if (!amountDecimal.isFinite() || amountDecimal.lessThanOrEqualTo(0)) throw businessError(400, 'Monto inválido')

  // Retenciones: opcionales; 0 o vacío = sin retenciones (se guarda null).
  let withholdingDecimal = null
  if (withholdingAmount != null && withholdingAmount !== '') {
    try { withholdingDecimal = toDecimal(withholdingAmount) } catch { throw businessError(400, 'Monto de retenciones inválido') }
    if (!withholdingDecimal.isFinite() || withholdingDecimal.lessThan(0)) throw businessError(400, 'Monto de retenciones inválido')
    if (withholdingDecimal.isZero()) withholdingDecimal = null
  }

  const [item, category, account] = await Promise.all([
    prisma.financeItem.findFirst({ where: { id: itemId, workspaceId } }),
    prisma.financeCategory.findFirst({ where: { id: categoryId, workspaceId } }),
    prisma.financeAccount.findFirst({ where: { id: accountId, workspaceId } }),
  ])
  if (!item) throw businessError(400, 'Item no encontrado')
  if (!category) throw businessError(400, 'Categoría no encontrada')
  if (category.type !== type) throw businessError(400, `Esa categoría es de ${category.type === 'income' ? 'ingresos' : 'egresos'}`)
  if (!account) throw businessError(400, 'Cuenta no encontrada')

  let resolvedPaymentMethod = null
  let resolvedAccountApplication = null
  let resolvedInvoiceId = null
  let resolvedInvoice = null
  let resolvedInvoiceApplied = null

  if (type === 'income') {
    if (!paymentMethod || !isValidPaymentMethod(paymentMethod)) throw businessError(400, 'Forma de cobro requerida')
    resolvedPaymentMethod = paymentMethod

    if (item.tracksAccount) {
      if (!accountApplication || !isValidAccountApplication(accountApplication)) {
        throw businessError(400, 'Indicá si aplica a factura, a cuenta, o no afecta la cuenta')
      }
      resolvedAccountApplication = accountApplication
      if (accountApplication === 'invoice') {
        if (!Number.isInteger(invoiceId)) throw businessError(400, 'Falta la factura')
        const invoice = await prisma.financeInvoice.findFirst({ where: { id: invoiceId, workspaceId, itemId, deletedAt: null }, include: { corrections: CREDIT_NOTES_INCLUDE } })
        if (!invoice) throw businessError(400, 'Factura no encontrada')
        // Una nota de crédito/débito no tiene cuenta corriente propia, y una
        // factura que ARCA rechazó nunca existió legalmente — las dos quedan
        // fuera del "facturado" del cliente (ver `signedAmount` en
        // customers.controller.js), así que aplicarles un cobro descuadraría
        // el saldo: lo cobrado existiría y lo facturado no.
        if (invoice.kind && invoice.kind !== 'invoice') {
          throw businessError(400, 'Una nota de crédito/débito no se cobra — aplicá el cobro a la factura que corrige.')
        }
        if (invoice.arcaStatus === 'rejected') {
          throw businessError(400, 'ARCA rechazó esa factura — no se le pueden aplicar cobros.')
        }
        // Factura en otra moneda que la cuenta (ej. USD cobrada en pesos): se
        // pide cuánto cancela, en la moneda de la factura, con la cotización que
        // carga la persona. Sin eso se sumaban pesos a una deuda en dólares.
        const invoiceCurrency = invoice.currency || 'ARS'
        if (invoiceCurrency !== account.currency) {
          if (invoiceAppliedAmount == null || invoiceAppliedAmount === '') {
            throw businessError(400, `La factura es en ${invoiceCurrency} y la cuenta en ${account.currency}: cargá la cotización para saber cuánto cancela en ${invoiceCurrency}`)
          }
          let parsed
          try { parsed = toDecimal(invoiceAppliedAmount) } catch { throw businessError(400, 'Monto convertido inválido') }
          if (!parsed.isFinite() || parsed.lessThanOrEqualTo(0)) throw businessError(400, 'Monto convertido inválido')
          resolvedInvoiceApplied = roundForCurrency(parsed, invoiceCurrency)
        }
        // Lo que anuló una nota de crédito ya no se cobra: una factura anulada
        // entera no acepta cobros nuevos. Un cobro que ya estaba imputado ahí
        // (se cargó antes de la NC) se puede seguir editando sin cambiarlo de
        // factura (`keptInvoiceId`): se valida como antes de la NC.
        const credited = invoiceId === keptInvoiceId ? toDecimal(0) : sumCredited(invoice.corrections)
        if (credited.greaterThan(0) && credited.greaterThanOrEqualTo(toDecimal(invoice.amount))) {
          throw businessError(400, 'Esa factura está anulada por una nota de crédito — imputá el cobro a otra factura o dejalo a cuenta.')
        }
        const pending = toDecimal(invoice.amount).minus(credited).minus(await invoiceCollected(invoiceId, excludeMovementId))
        const pendingLabel = `${invoiceCurrency} ${pending.toString()}`
        // Lo retenido también cancela la factura: el tope es para la suma.
        if (resolvedInvoiceApplied) {
          if (resolvedInvoiceApplied.greaterThan(pending)) {
            throw businessError(400, `Lo que cancela este cobro supera el saldo pendiente de la factura (${pendingLabel})`)
          }
        } else if (amountDecimal.plus(withholdingDecimal || 0).greaterThan(pending)) {
          throw businessError(400, withholdingDecimal
            ? `El monto más las retenciones supera el saldo pendiente de la factura (${pendingLabel})`
            : `El monto supera el saldo pendiente de la factura (${pendingLabel})`)
        }
        resolvedInvoiceId = invoiceId
        resolvedInvoice = invoice
      }
    } else if (accountApplication) {
      throw businessError(400, 'Este item no está marcado como cliente')
    }

    if (paymentMethod === 'check') {
      // Banco emisor ya no se pide (queda legacy en los cheques viejos). La
      // factura asociada de un cliente va por accountApplication='invoice';
      // `check.invoiceNumber` (texto libre) es solo para items sin cuenta corriente.
      if (!check?.number?.trim() || !check?.estimatedCollectionDate) {
        throw businessError(400, 'Faltan datos del cheque (número y fecha de cobro)')
      }
    }
  } else if (paymentMethod || accountApplication) {
    throw businessError(400, 'Forma de cobro y aplicación a cuenta son solo para ingresos')
  }

  // Las retenciones solo tienen sentido en un cobro que cancela deuda de un
  // cliente: aplicado a una factura o a cuenta. En "no afecta la cuenta" o en
  // un egreso no hay deuda que cancelar.
  if (withholdingDecimal && !['invoice', 'on_account'].includes(resolvedAccountApplication)) {
    throw businessError(400, 'Las retenciones solo van en un cobro de un cliente aplicado a una factura o a cuenta')
  }

  return { item, category, account, amountDecimal, withholdingDecimal, resolvedPaymentMethod, resolvedAccountApplication, resolvedInvoiceId, resolvedInvoice, resolvedInvoiceApplied }
}

// Etiqueta legible de a qué se aplica un cobro de un cliente — para el
// historial: pasar un ingreso de "A cuenta" a "Factura FC A 0001-00000161" es
// un cambio tan auditable como el monto o la fecha.
function appliedToLabel(accountApplication, invoiceNumber) {
  if (accountApplication === 'invoice') return `Factura ${invoiceNumber || '(sin número)'}`
  if (accountApplication === 'on_account') return 'A cuenta'
  if (accountApplication === 'no_effect') return 'No afecta la cuenta'
  return null
}

// GET /api/finanzas/movements?type=income|expense&from=&to=&itemId=&categoryId=&accountId=&search=
async function listMovements(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { type, from, to, itemId, categoryId, accountId, search } = req.query
    const where = { workspaceId, deletedAt: null }
    if (type) where.type = type
    if (itemId) where.itemId = Number(itemId)
    if (categoryId) where.categoryId = Number(categoryId)
    if (accountId) where.accountId = Number(accountId)
    if (from || to) {
      where.date = {}
      const fromDate = parseDate(from)
      const toDate = parseDate(to)
      if (fromDate) where.date.gte = fromDate
      if (toDate) where.date.lte = toDate
    }
    if (search && search.trim()) where.AND = buildTextSearchFilters(search, p => ({ item: { name: p } }))

    const movements = await prisma.financeMovement.findMany({ where, orderBy: { date: 'desc' }, include: MOVEMENT_INCLUDE })
    res.json(movements)
  } catch (err) { next(err) }
}

// GET /api/finanzas/movements/:id
async function getMovement(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const movement = await prisma.financeMovement.findFirst({ where: { id: Number(req.params.id), workspaceId }, include: MOVEMENT_INCLUDE })
    if (!movement) return res.status(404).json({ error: 'Movimiento no encontrado' })
    res.json(movement)
  } catch (err) { next(err) }
}

const MAX_CHECKS_PER_PAYMENT = 30

/**
 * Un pago entregado en varios cheques (`checks`: 2 o más `{ number,
 * estimatedCollectionDate, amount }`). Devuelve los cheques validados con su
 * monto como Decimal y el total, o null si el body trae un solo cheque (el
 * camino de siempre, con `check` + `amount`). Lanza 400 si algo no valida.
 */
function resolveCheckParts(paymentMethod, checks) {
  if (paymentMethod !== 'check' || !Array.isArray(checks) || checks.length < 2) return null
  if (checks.length > MAX_CHECKS_PER_PAYMENT) throw businessError(400, `Como mucho ${MAX_CHECKS_PER_PAYMENT} cheques por pago`)
  let total = toDecimal(0)
  const parts = checks.map((c, i) => {
    const n = i + 1
    if (!c?.number?.trim() || !c?.estimatedCollectionDate) throw businessError(400, `Faltan datos del cheque ${n} (número y fecha de cobro)`)
    if (!parseDate(c.estimatedCollectionDate)) throw businessError(400, `Fecha de cobro inválida en el cheque ${n}`)
    let amount
    try { amount = toDecimal(c.amount) } catch { throw businessError(400, `Monto inválido en el cheque ${n}`) }
    if (!amount.isFinite() || amount.lessThanOrEqualTo(0)) throw businessError(400, `Monto inválido en el cheque ${n}`)
    total = total.plus(amount)
    return { number: c.number.trim(), estimatedCollectionDate: c.estimatedCollectionDate, invoiceNumber: c.invoiceNumber, amount }
  })
  return { parts, total }
}

// POST /api/finanzas/movements — carga de ingreso o egreso (sección 4.7 del spec)
//
// Un pago en varios cheques llega con `checks` (2 o más) en vez de `check`: se
// crea UN movimiento por cheque, todos en la misma transacción, con los mismos
// datos (item, categoría, cuenta, fecha, factura/aplicación, nota) y el monto
// de cada cheque; los cheques comparten `paymentGroup`. Son movimientos aparte
// porque cada cheque se acredita (otra fecha, otra cuenta, sus impuestos) o se
// rechaza por separado. El tope de la factura se valida contra el TOTAL; las
// retenciones y la cuota de un Extra van en el primero. Responde 201 con el
// array de movimientos (con un solo cheque, el movimiento suelto como siempre).
async function createMovement(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { type, date, itemId, categoryId, accountId, amount, note, paymentMethod, accountApplication, invoiceId, taxIds, check, checks, extraPaymentId, withholdingAmount, invoiceAppliedAmount } = req.body

    const parsedDate = parseDate(date)
    if (!parsedDate) return res.status(400).json({ error: 'Fecha inválida' })

    const multi = type === 'income' ? resolveCheckParts(paymentMethod, checks) : null
    const resolved = await resolveMovementFields(workspaceId, {
      type, itemId, categoryId, accountId, paymentMethod, accountApplication, invoiceId, withholdingAmount, invoiceAppliedAmount,
      amount: multi ? multi.total.toString() : amount,
      check: multi ? multi.parts[0] : check,
    })
    const { item, account, amountDecimal, withholdingDecimal, resolvedPaymentMethod, resolvedAccountApplication, resolvedInvoiceId, resolvedInvoice, resolvedInvoiceApplied } = resolved

    // Si hay extras con pagos pendientes, ofrecer asociarlo a uno (3.6) — solo
    // tiene sentido para ingresos de un item con seguimiento, no atado a cheque
    // (el link se hace cuando el cobro es real, no cuando queda pendiente).
    let extraPayment = null
    if (extraPaymentId != null) {
      if (!Number.isInteger(extraPaymentId)) return res.status(400).json({ error: 'extraPaymentId inválido' })
      extraPayment = await prisma.financeExtraPayment.findFirst({
        where: { id: extraPaymentId, workspaceId, movementId: null, extra: { itemId, deletedAt: null } },
        include: { extra: true },
      })
      if (!extraPayment) return res.status(400).json({ error: 'Ese pago del extra no existe o ya está cobrado' })
    }

    const cleanTaxIds = Array.isArray(taxIds) ? [...new Set(taxIds.filter(Number.isInteger))] : []

    // Un movimiento por parte: con varios cheques, uno por cheque; si no, el único.
    const parts = multi
      ? multi.parts.map(p => ({ amount: p.amount, check: p }))
      : [{ amount: amountDecimal, check: resolvedPaymentMethod === 'check' ? check : null }]
    const paymentGroup = multi ? randomUUID() : null
    // En otra moneda que la factura, lo que cancela el pago se reparte entre los
    // cheques en proporción a lo que trae cada uno (las retenciones, en el primero).
    const appliedParts = !resolvedInvoiceApplied ? parts.map(() => null)
      : parts.length === 1 ? [resolvedInvoiceApplied]
        : splitProportionally(resolvedInvoiceApplied, parts.map((p, i) => p.amount.plus(i === 0 && withholdingDecimal ? withholdingDecimal : 0)), resolvedInvoice.currency || 'ARS')

    const checkNumbers = parts.filter(p => p.check).map(p => p.check.number.trim())
    if (new Set(checkNumbers).size !== checkNumbers.length) {
      return res.status(400).json({ error: 'Hay dos cheques con el mismo número en este pago' })
    }
    const movementIds = await prisma.$transaction(async (tx) => {
      // Un cheque no se carga dos veces (doble clic, dos pestañas, o el mismo cheque
      // cargado de nuevo días después): mismo número y mismo item, vivo y no rechazado.
      // El lock por item hace que un segundo pedido simultáneo espere y vea el primero.
      if (checkNumbers.length) {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`finance-check:${workspaceId}:${itemId}`}))`
        const dup = await tx.financeCheck.findFirst({
          where: {
            workspaceId, number: { in: checkNumbers }, deletedAt: null, status: { not: 'rejected' },
            movement: { itemId, deletedAt: null },
          },
          select: { number: true },
        })
        if (dup) throw businessError(409, `Ya hay un cheque N° ${dup.number} cargado para este item`)
      }
      const ids = []
      for (const [i, part] of parts.entries()) {
        const first = i === 0
        const movement = await tx.financeMovement.create({
          data: {
            workspaceId, type, date: parsedDate, itemId, categoryId, accountId,
            amount: part.amount.toString(), note: note?.trim() || null,
            withholdingAmount: first && withholdingDecimal ? withholdingDecimal.toString() : null,
            paymentMethod: resolvedPaymentMethod, accountApplication: resolvedAccountApplication, invoiceId: resolvedInvoiceId,
            invoiceAppliedAmount: appliedParts[i] ? appliedParts[i].toString() : null,
            createdById: req.user.userId,
          },
        })

        if (part.check) {
          // Con cheque, el bloque de impuestos se oculta en el modal y se
          // completa recién al acreditar (ver checks.controller.js, Etapa 5) —
          // cualquier taxIds que haya llegado igual se ignora a propósito.
          await tx.financeCheck.create({
            data: {
              workspaceId, movementId: movement.id, number: part.check.number.trim(),
              invoiceNumber: !item.tracksAccount ? (part.check.invoiceNumber?.trim() || null) : null,
              estimatedCollectionDate: parseDate(part.check.estimatedCollectionDate) || new Date(part.check.estimatedCollectionDate),
              paymentGroup,
            },
          })
        } else if (cleanTaxIds.length > 0) {
          await resolveAndApplyTaxes(tx, {
            workspaceId, accountId, taxIds: cleanTaxIds, baseAmount: part.amount, currency: account.currency,
            date: movement.date, itemId: movement.itemId, movementId: movement.id,
          })
        }

        if (extraPayment && first) {
          await tx.financeExtraPayment.update({ where: { id: extraPayment.id }, data: { movementId: movement.id } })
          // Estado pasa a "cobrado" automáticamente cuando todos los pagos están cobrados (3.6).
          const remaining = await tx.financeExtraPayment.count({ where: { extraId: extraPayment.extraId, movementId: null } })
          if (remaining === 0) await tx.financeExtra.update({ where: { id: extraPayment.extraId }, data: { status: 'collected' } })
        }

        ids.push(movement.id)
      }
      return ids
    })

    for (const [i, movementId] of movementIds.entries()) {
      await logFinanceAudit({
        workspaceId, entityType: 'movement', entityId: movementId, action: 'create', userId: req.user.userId,
        entityLabel: multi
          ? `ingreso de ${item.name} (cheque ${i + 1} de ${movementIds.length})`
          : `${type === 'income' ? 'ingreso' : 'egreso'} de ${item.name}`,
      })
    }

    if (!multi) {
      const full = await prisma.financeMovement.findUnique({ where: { id: movementIds[0] }, include: MOVEMENT_INCLUDE })
      return res.status(201).json(full)
    }
    const all = await prisma.financeMovement.findMany({ where: { id: { in: movementIds } }, orderBy: { id: 'asc' }, include: MOVEMENT_INCLUDE })
    res.status(201).json(all)
  } catch (err) { next(err) }
}

// Borra (hard) las líneas de impuesto aplicadas a un movimiento + sus egresos
// hijos generados — usado al editar (recalcular desde cero) y al intentar
// "reabrir" un movimiento que había quedado con impuestos viejos. Nunca se
// soft-deletean: son 100% derivados, no hay nada que "restaurar" ahí (restaurar
// el padre vuelve a generarlos).
async function clearGeneratedTaxes(tx, movementId) {
  const lines = await tx.financeMovementTax.findMany({ where: { movementId }, select: { id: true, generatedMovementId: true } })
  if (lines.length === 0) return
  await tx.financeMovementTax.deleteMany({ where: { movementId } })
  const childIds = lines.map(l => l.generatedMovementId).filter(Boolean)
  if (childIds.length) await tx.financeMovement.deleteMany({ where: { id: { in: childIds } } })
}

// PATCH /api/finanzas/movements/:id
async function updateMovement(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeMovement.findFirst({
      where: { id, workspaceId },
      include: {
        item: true, category: true, account: true, invoice: true, check: true, taxes: true,
        extraPayment: { select: { id: true, extraId: true } },
      },
    })
    if (!existing) return res.status(404).json({ error: 'Movimiento no encontrado' })
    if (existing.sourceMovementId != null) {
      return res.status(409).json({ error: 'Este movimiento se generó automáticamente por un impuesto — editalo desde el movimiento original.' })
    }
    if (existing.check && existing.check.status !== 'pending') {
      return res.status(409).json({ error: 'No se puede editar un movimiento con un cheque ya acreditado o rechazado.' })
    }

    const body = req.body
    if (body.type !== undefined && body.type !== existing.type) {
      return res.status(400).json({ error: 'El tipo (ingreso/egreso) no se puede editar — eliminá el movimiento y cargalo de nuevo.' })
    }
    if (body.paymentMethod !== undefined && body.paymentMethod !== existing.paymentMethod) {
      return res.status(400).json({ error: 'La forma de cobro no se puede editar — eliminá el movimiento y cargalo de nuevo.' })
    }

    const merged = {
      type: existing.type,
      itemId: body.itemId !== undefined ? body.itemId : existing.itemId,
      categoryId: body.categoryId !== undefined ? body.categoryId : existing.categoryId,
      accountId: body.accountId !== undefined ? body.accountId : existing.accountId,
      amount: body.amount !== undefined ? body.amount : existing.amount,
      paymentMethod: existing.paymentMethod,
      accountApplication: body.accountApplication !== undefined ? body.accountApplication : existing.accountApplication,
      invoiceId: body.invoiceId !== undefined ? body.invoiceId : existing.invoiceId,
      withholdingAmount: body.withholdingAmount !== undefined ? body.withholdingAmount : existing.withholdingAmount,
      invoiceAppliedAmount: body.invoiceAppliedAmount !== undefined ? body.invoiceAppliedAmount : existing.invoiceAppliedAmount,
      check: existing.check ? { number: existing.check.number, estimatedCollectionDate: existing.check.estimatedCollectionDate } : undefined,
    }

    const resolved = await resolveMovementFields(workspaceId, merged, {
      excludeMovementId: id,
      keptInvoiceId: existing.accountApplication === 'invoice' ? existing.invoiceId : null,
    })
    const { item, account, amountDecimal, withholdingDecimal, resolvedAccountApplication, resolvedInvoiceId, resolvedInvoice, resolvedInvoiceApplied } = resolved

    const parsedDate = body.date !== undefined ? parseDate(body.date) : existing.date
    if (parsedDate === undefined) return res.status(400).json({ error: 'Fecha inválida' })

    const hasCheck = !!existing.check
    const cleanTaxIds = body.taxIds !== undefined
      ? [...new Set((Array.isArray(body.taxIds) ? body.taxIds : []).filter(Number.isInteger))]
      : existing.taxes.map(t => t.taxId)

    await prisma.$transaction(async (tx) => {
      await tx.financeMovement.update({
        where: { id },
        data: {
          date: parsedDate, itemId: merged.itemId, categoryId: merged.categoryId, accountId: merged.accountId,
          amount: amountDecimal.toString(), note: body.note !== undefined ? (body.note?.trim() || null) : undefined,
          withholdingAmount: withholdingDecimal ? withholdingDecimal.toString() : null,
          accountApplication: resolvedAccountApplication, invoiceId: resolvedInvoiceId,
          invoiceAppliedAmount: resolvedInvoiceApplied ? resolvedInvoiceApplied.toString() : null,
        },
      })

      // Un cobro "a cuenta" puede estar vinculado a una cuota de un Extra. Si
      // pasa a aplicarse a una factura (o a "no afecta la cuenta"), esa cuota
      // ya no está cobrada por este movimiento: se desvincula, igual que al
      // eliminarlo (y un extra "cobrado" vuelve a "terminado").
      if (existing.extraPayment && resolvedAccountApplication !== 'on_account') {
        await tx.financeExtraPayment.update({ where: { id: existing.extraPayment.id }, data: { movementId: null } })
        await tx.financeExtra.updateMany({
          where: { id: existing.extraPayment.extraId, status: 'collected' },
          data: { status: 'finished' },
        })
      }

      if (hasCheck && body.checkInvoiceNumber !== undefined) {
        await tx.financeCheck.update({
          where: { id: existing.check.id },
          data: { invoiceNumber: !item.tracksAccount ? (body.checkInvoiceNumber?.trim() || null) : null },
        })
      }

      // Si es el egreso de un pago al equipo de un Extra, el monto puede haber cambiado.
      await recomputeTeamPaid(tx, { movementId: id })

      if (!hasCheck) {
        await clearGeneratedTaxes(tx, id)
        if (cleanTaxIds.length > 0) {
          await resolveAndApplyTaxes(tx, {
            workspaceId, accountId: merged.accountId, taxIds: cleanTaxIds, baseAmount: amountDecimal, currency: account.currency,
            date: parsedDate, itemId: merged.itemId, movementId: id,
          })
        }
      }
    })

    await logFinanceAudit({
      workspaceId, entityType: 'movement', entityId: id, action: 'update', userId: req.user.userId,
      entityLabel: `${existing.type === 'income' ? 'ingreso' : 'egreso'} de ${item.name}`,
      before: {
        date: existing.date, item: existing.item.name, category: existing.category.name, account: existing.account.name,
        amount: existing.amount.toString(), withholding: existing.withholdingAmount ? existing.withholdingAmount.toString() : null, note: existing.note,
        appliedTo: appliedToLabel(existing.accountApplication, existing.invoice?.number),
        converted: existing.invoiceAppliedAmount ? `${existing.invoice?.currency || ''} ${existing.invoiceAppliedAmount.toString()}`.trim() : null,
      },
      after: {
        date: parsedDate, item: item.name, category: resolved.category.name,
        account: account.name, amount: amountDecimal.toString(), withholding: withholdingDecimal ? withholdingDecimal.toString() : null, note: body.note !== undefined ? (body.note?.trim() || null) : existing.note,
        appliedTo: appliedToLabel(resolvedAccountApplication, resolvedInvoice?.number),
        converted: resolvedInvoiceApplied ? `${resolvedInvoice.currency || ''} ${resolvedInvoiceApplied.toString()}`.trim() : null,
      },
      fieldLabels: {
        date: { label: 'Fecha', format: 'date' }, item: { label: 'Item' }, category: { label: 'Categoría' },
        account: { label: 'Cuenta' }, amount: { label: 'Monto', format: 'money' }, withholding: { label: 'Retenciones', format: 'money' }, note: { label: 'Nota' },
        appliedTo: { label: 'Aplicado a' }, converted: { label: 'Cancela de la factura' },
      },
    })

    const full = await prisma.financeMovement.findUnique({ where: { id }, include: MOVEMENT_INCLUDE })
    res.json(full)
  } catch (err) { next(err) }
}

// DELETE /api/finanzas/movements/:id — soft-delete, cascada a hijos (impuestos) y al cheque
async function deleteMovement(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeMovement.findFirst({ where: { id, workspaceId }, include: { item: true, check: true } })
    if (!existing) return res.status(404).json({ error: 'Movimiento no encontrado' })
    if (existing.sourceMovementId != null) {
      return res.status(409).json({ error: 'Este movimiento se generó automáticamente por un impuesto — eliminalo destildando el impuesto en el movimiento original.' })
    }

    const now = new Date()
    await prisma.$transaction(async (tx) => {
      await tx.financeMovement.update({ where: { id }, data: { deletedAt: now, deletedById: req.user.userId } })
      await tx.financeMovement.updateMany({ where: { sourceMovementId: id, deletedAt: null }, data: { deletedAt: now, deletedById: req.user.userId } })
      if (existing.check) await tx.financeCheck.update({ where: { id: existing.check.id }, data: { deletedAt: now, deletedById: req.user.userId } })
      // Si era el cobro de una cuota de un Extra, la cuota vuelve a quedar
      // pendiente (y un extra "cobrado" vuelve a "terminado").
      const linkedPayments = await tx.financeExtraPayment.findMany({ where: { movementId: id }, select: { id: true, extraId: true } })
      if (linkedPayments.length) {
        await tx.financeExtraPayment.updateMany({ where: { movementId: id }, data: { movementId: null } })
        await tx.financeExtra.updateMany({ where: { id: { in: linkedPayments.map(p => p.extraId) }, status: 'collected' }, data: { status: 'finished' } })
      }
      await recomputeTeamPaid(tx, { movementId: id })
    })

    await logFinanceAudit({
      workspaceId, entityType: 'movement', entityId: id, action: 'delete', userId: req.user.userId,
      entityLabel: `${existing.type === 'income' ? 'ingreso' : 'egreso'} de ${existing.item?.name || '—'}`,
    })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// POST /api/finanzas/movements/:id/restore
async function restoreMovement(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeMovement.findFirst({
      where: { id, workspaceId, deletedAt: { not: null } },
      include: { item: true, check: true, invoice: true },
    })
    if (!existing) return res.status(404).json({ error: 'Movimiento eliminado no encontrado' })
    if (existing.sourceMovementId != null) {
      return res.status(409).json({ error: 'Este movimiento se generó automáticamente por un impuesto — restauralo desde el movimiento original.' })
    }

    if (existing.accountApplication === 'invoice' && existing.invoiceId) {
      const invoice = await prisma.financeInvoice.findFirst({ where: { id: existing.invoiceId, workspaceId, deletedAt: null } })
      if (invoice) {
        const pending = toDecimal(invoice.amount).minus(await invoiceCollected(invoice.id))
        if (appliedAmount(existing).greaterThan(pending)) {
          return res.status(409).json({ error: `No se puede restaurar: superaría el saldo pendiente de la factura ($ ${pending.toString()})` })
        }
      }
    }

    const now = new Date()
    await prisma.$transaction(async (tx) => {
      await tx.financeMovement.update({ where: { id }, data: { deletedAt: null, deletedById: null } })
      await tx.financeMovement.updateMany({ where: { sourceMovementId: id }, data: { deletedAt: null, deletedById: null } })
      if (existing.check) await tx.financeCheck.update({ where: { id: existing.check.id }, data: { deletedAt: null, deletedById: null } })
      await recomputeTeamPaid(tx, { movementId: id })
    })

    await logFinanceAudit({
      workspaceId, entityType: 'movement', entityId: id, action: 'restore', userId: req.user.userId,
      entityLabel: `${existing.type === 'income' ? 'ingreso' : 'egreso'} de ${existing.item?.name || '—'}`,
    })
    const full = await prisma.financeMovement.findUnique({ where: { id }, include: MOVEMENT_INCLUDE })
    res.json(full)
  } catch (err) { next(err) }
}

module.exports = { createMovement, listMovements, getMovement, updateMovement, deleteMovement, restoreMovement, MOVEMENT_INCLUDE }
