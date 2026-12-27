const crypto = require('crypto')
const archiver = require('archiver')
const prisma = require('../../lib/prisma')
const objectStorage = require('../../services/objectStorage.service')
const { sendInvoicesEmail } = require('../../services/email.service')
const { getEffectiveCategoryLimitMb } = require('../../lib/storageBudget')
const { detectImageType } = require('../../lib/imageType')
const { detectDocumentType } = require('../../lib/documentType')
const { safeContentDisposition } = require('../../lib/contentDisposition')
const { logFinanceAudit } = require('../../lib/financeAudit')
const { toDecimal, roundForCurrency, sumApplied, sumCredited, COLLECTION_SELECT } = require('../../lib/financeMoney')
const { getArcaClient, toMinorUnits, formatVoucherNumber, buildArcaItems } = require('../../lib/arcaClient')
const { getIssuedVoucher } = require('../../lib/arcaVoucherDocument')
const financeExport = require('../../services/financeExport.service')
const { isValidArcaVatRate } = require('../../lib/financeCatalog')
const { parseDate, computeInvoiceStatus, businessError } = require('./_shared')
const { isDangerousMime } = require('../../lib/dangerousMime')
const { buildTextSearchFilters } = require('../../lib/textSearch')

const MAX_FILE_BYTES = 20 * 1024 * 1024 // 20MB — comprobantes/facturas, no media pesado
const PRESIGN_EXPIRES_IN = 900
const MAX_ZIP_ENTRIES = 200
const INVOICE_FIELD_LABELS = {
  number: { label: 'Número' }, issueDate: { label: 'Emisión', format: 'date' }, dueDate: { label: 'Vencimiento', format: 'date' },
  concept: { label: 'Concepto' }, amount: { label: 'Monto', format: 'money' },
}

const INVOICE_INCLUDE = {
  // legalName/ivaCondition/address: la pestaña Facturas (todo el workspace) abre
  // la nota de crédito/débito sin tener el detalle del cliente cargado.
  item: { select: { id: true, name: true, email: true, legalName: true, ivaCondition: true, address: true } },
  issuer: { select: { id: true, name: true, taxCondition: true } },
  attachments: { where: { deletedAt: null, status: 'ready' }, orderBy: { createdAt: 'asc' } },
  collections: { where: { deletedAt: null }, select: COLLECTION_SELECT },
  relatedInvoice: { select: { id: true, number: true } },
  // `amount` para `sumCredited`: una NC viva deja la factura "Anulada" (computeInvoiceStatus).
  corrections: { where: { deletedAt: null }, select: { id: true, kind: true, number: true, arcaStatus: true, amount: true } },
}

function invoiceLabel(inv) {
  return `factura ${inv.number || '(pendiente de ARCA)'}`
}

/**
 * Resuelve, según Workspace.financeIvaMode, qué representa el `amountDecimal`
 * tipeado por el usuario y qué hay que guardar/mandarle a ARCA. Solo aplica
 * cuando el emisor es responsable_inscripto (único caso con `ivaRate`):
 * - 'add' (default): el monto tipeado es NETO — se guarda el total CON IVA
 *   (lo que realmente se le cobra al cliente) y a ARCA se le manda `net`+`vat`.
 * - 'included' (legacy): el monto tipeado YA incluye el IVA — se guarda tal
 *   cual y a ARCA se le manda `gross`+`vat` (comportamiento histórico).
 * Fuera de ese caso (monotributo/exento, o sin ivaRate) no hay nada que
 * resolver: se guarda y se manda el monto tipeado sin tocar.
 */
function resolveIvaAmounts(amountDecimal, ivaRate, appliesVat, ivaMode) {
  if (!appliesVat || ivaMode !== 'add') {
    return { storedAmount: amountDecimal, arcaAmountCents: toMinorUnits(amountDecimal), arcaVatMode: 'gross' }
  }
  const rate = toDecimal(ivaRate)
  const gross = roundForCurrency(amountDecimal.times(toDecimal(1).plus(rate.dividedBy(100))), 'ARS')
  return { storedAmount: gross, arcaAmountCents: toMinorUnits(amountDecimal), arcaVatMode: 'net' }
}

function shapeInvoice(inv) {
  const collected = sumApplied(inv.collections)
  const { collections, ...rest } = inv
  return { ...rest, collected: collected.toString(), credited: sumCredited(inv.corrections).toString(), status: computeInvoiceStatus(inv, collected) }
}

async function assertWithinQuota(workspaceId, extraBytes) {
  const limitMb = await getEffectiveCategoryLimitMb(workspaceId, 'financeAttachmentsMaxMbOverride', 'financeAttachmentsMaxMbPerWorkspace')
  if (!limitMb) return null
  const limitBytes = limitMb * 1024 * 1024
  const agg = await prisma.financeAttachment.aggregate({
    where: { workspaceId, status: { in: ['ready', 'pending'] } }, _sum: { sizeBytes: true },
  })
  const used = agg._sum.sizeBytes || 0
  if (used + extraBytes > limitBytes) return `Se alcanzó el límite de almacenamiento de adjuntos de Finanzas (${limitMb} MB).`
  return null
}

// "YYYY-MM-DD" estricto → límite del día en UTC. `issueDate` se guarda a las
// 12:00 UTC (ver parseDate), así que comparar contra el día entero
// [00:00, 23:59:59.999] incluye la factura sea cual sea la hora que tenga.
function dayBound(value, end) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return undefined
  const d = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`)
  return isNaN(d.getTime()) ? undefined : d
}

// GET /api/finanzas/invoices?itemId=&status=&year=&from=&to=&issuerId=&search=
// Sin `itemId` lista las de todo el workspace (pestaña Facturas). `from`/`to`
// son días de emisión inclusive; `issuerId=none` = las informativas (sin emisor).
async function listInvoices(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { itemId, status, year, from, to, issuerId, search } = req.query
    const where = { workspaceId, deletedAt: null }
    if (itemId) where.itemId = Number(itemId)
    if (year) {
      where.issueDate = { gte: new Date(Date.UTC(Number(year), 0, 1)), lt: new Date(Date.UTC(Number(year) + 1, 0, 1)) }
    }
    if (from || to) {
      const gte = from ? dayBound(from, false) : null
      const lte = to ? dayBound(to, true) : null
      if (gte === undefined || lte === undefined) return res.status(400).json({ error: 'Fecha inválida (formato YYYY-MM-DD).' })
      if (gte && lte && gte > lte) return res.status(400).json({ error: 'La fecha "desde" es posterior a "hasta".' })
      where.issueDate = { ...where.issueDate, ...(gte && { gte }), ...(lte && { lte }) }
    }
    if (issuerId === 'none') where.issuerId = null
    else if (issuerId) {
      const id = Number(issuerId)
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Emisor inválido.' })
      where.issuerId = id
    }
    if (search && search.trim()) {
      where.AND = buildTextSearchFilters(search, ['number', 'concept'])
    }

    // `id` como segundo criterio: todas las facturas emitidas hoy comparten
    // la misma `issueDate` (solo fecha, sin hora) — sin esto, el orden entre
    // ellas queda indefinido y una recién creada podía aparecer a la mitad.
    const invoices = await prisma.financeInvoice.findMany({ where, orderBy: [{ issueDate: 'desc' }, { id: 'desc' }], include: INVOICE_INCLUDE })
    let shaped = invoices.map(shapeInvoice)
    if (status) shaped = shaped.filter(i => i.status === status)
    res.json(shaped)
  } catch (err) { next(err) }
}

// Traduce un IssueOutcome (de `issue()`, `issueCreditNote()`, `issueDebitNote()`
// o `recover()` — misma forma en los 4) al patch de columnas a guardar.
// Compartido por emitArcaInvoice, emitArcaNote y reconcileInvoice para no
// triplicar esta lógica.
function applyIssueOutcomeData(outcome) {
  const data = {}
  if (outcome.kind === 'authorized') {
    const v = outcome.voucher
    data.number = formatVoucherNumber(v.salesPoint, v.number)
    data.cae = v.cae
    data.caeExpiresAt = parseDate(v.caeExpiry)
    data.voucherType = v.voucherClass
    data.arcaStatus = 'authorized'
    data.arcaResponseRaw = { totals: v.totals, qr: v.qr, voucher: v }
  } else if (outcome.kind === 'rejected') {
    data.arcaStatus = 'rejected'
    data.arcaResponseRaw = { issues: (outcome.issues || []).map(i => ({ code: i.code, message: i.message })) }
  } else if (outcome.kind === 'conflict') {
    data.arcaStatus = 'conflict'
    data.arcaResponseRaw = { reason: outcome.reason }
  } else {
    // 'indeterminate'
    data.arcaStatus = 'indeterminate'
    data.arcaResponseRaw = { lookup: outcome.lookup?.kind || null }
  }
  return data
}

// Error de transporte/infraestructura al llamar a ARCA (no es un `rejected`
// de negocio, que viene como outcome, no como excepción). Si el error trae
// `issues` (ArcaFiscalIssue[], lo tiran algunos errores del SDK) se guardan
// también — mismo detalle que un `rejected`, para no perder información útil.
function arcaErrorData(err) {
  const raw = { error: err.message || String(err) }
  if (Array.isArray(err.issues) && err.issues.length) {
    raw.issues = err.issues.map(i => ({ code: i.code, message: i.message }))
  }
  return { arcaResponseRaw: raw }
}

// ── Idempotencia de la emisión ───────────────────────────────────────────────
// El frontend genera la clave al abrir el modal y la manda en cada intento. Antes se
// generaba una por pedido: si la respuesta se perdía (corte, timeout) y la persona
// volvía a apretar "Guardar", se emitía una SEGUNDA factura real en ARCA.
// Estados en los que no se sabe si ARCA emitió el comprobante: no se borra ni se emite
// otro encima hasta reconciliarlo.
const UNCERTAIN_ARCA_STATUSES = ['indeterminate', 'conflict']
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Una fila 'indeterminate' sin respuesta guardada y más nueva que esto es un pedido
// que todavía está hablando con ARCA: no se reconcilia (se devolvería a medias).
const IN_FLIGHT_MS = 2 * 60 * 1000

/** La clave del pedido (validada) o una nueva si el cliente no la mandó. */
function parseIdempotencyKey(raw) {
  if (raw === undefined || raw === null || raw === '') return crypto.randomUUID()
  if (typeof raw !== 'string' || !UUID_RE.test(raw)) throw businessError(400, 'Clave de idempotencia inválida')
  return raw.toLowerCase()
}

function isInFlight(row, now = Date.now()) {
  return row.arcaStatus === 'indeterminate' && row.arcaResponseRaw == null
    && now - new Date(row.createdAt).getTime() < IN_FLIGHT_MS
}

/** El comprobante ya creado con esta clave en el workspace, o null. */
async function findByIdempotencyKey(workspaceId, key) {
  const row = await prisma.financeInvoice.findUnique({ where: { arcaIdempotencyKey: key }, include: INVOICE_INCLUDE })
  if (!row) return null
  // La clave es única en toda la base: una de otro workspace no se revela.
  if (row.workspaceId !== workspaceId) throw businessError(409, 'Esta clave ya se usó para otro comprobante')
  return row
}

/**
 * Reintento con una clave ya usada: devuelve el comprobante que se creó con ella en
 * vez de emitir otro. Si quedó a medias (indeterminado o en conflicto, y ya no está
 * en vuelo) retoma su conciliación con ARCA. `matches` valida que la clave sea de
 * este mismo tipo de comprobante.
 */
async function replayEmission(row, matches) {
  if (!matches(row)) throw businessError(409, 'Esta clave ya se usó para otro comprobante')
  if (row.deletedAt) throw businessError(409, 'El comprobante creado con esta clave fue eliminado')
  if (UNCERTAIN_ARCA_STATUSES.includes(row.arcaStatus) && !isInFlight(row) && row.issuerId) {
    const issuer = await prisma.financeIssuer.findUnique({ where: { id: row.issuerId } })
    if (issuer) return reconcileInvoice(row, issuer)
  }
  return row
}

/**
 * Crea la fila de reserva. Si otro pedido con la misma clave la creó un instante antes
 * (dos clics, o un reintento mientras el primero sigue), devuelve `{ replay }` con esa
 * fila en vez de fallar.
 */
async function reserveEmission(workspaceId, key, data) {
  try {
    return { invoice: await prisma.financeInvoice.create({ data }) }
  } catch (err) {
    if (err.code === 'P2002') {
      const replay = await findByIdempotencyKey(workspaceId, key)
      if (replay) return { replay }
    }
    throw err
  }
}

/**
 * Emite una factura real contra ARCA para el emisor/cliente dados y persiste
 * el resultado. Crea la fila ANTES de llamar a `issue()` (con arcaStatus
 * 'indeterminate' + la idempotencyKey) para que, si el proceso se cae a mitad
 * de la llamada SOAP, el registro ya exista y pueda reconciliarse más
 * adelante con `recover()` (Etapa 5) — nunca se pierde la clave de
 * idempotencia. Devuelve la fila final (con include completo).
 */
async function emitArcaInvoice({ workspaceId, userId, item, issuer, issueDate, dueDate, concept, amountDecimal, ivaRate, ivaMode, idempotencyKey = crypto.randomUUID() }) {
  if (!issuer.active) throw businessError(400, 'Este emisor está desactivado')
  if (!item.ivaCondition) throw businessError(400, 'Este cliente no tiene condición de IVA cargada — configurala en su ficha antes de facturar electrónicamente.')
  if (item.ivaCondition !== 'consumidor_final' && !item.taxId) {
    throw businessError(400, 'Este cliente no tiene CUIT cargado — hace falta para facturar electrónicamente (salvo consumidor final).')
  }
  const appliesVat = issuer.taxCondition === 'responsable_inscripto'
  if (appliesVat) {
    if (!isValidArcaVatRate(ivaRate)) throw businessError(400, 'Elegí una alícuota de IVA válida (0, 2.5, 5, 10.5, 21 o 27%)')
  }

  // `amountDecimal` es el monto tipeado por el usuario — ver resolveIvaAmounts
  // para qué representa según Workspace.financeIvaMode. `storedAmount` es lo
  // que se guarda (y lo que la cuenta corriente del cliente usa como "lo
  // facturado"); `arcaAmountCents`/`arcaVatMode` es lo que se le manda a ARCA.
  const { storedAmount, arcaAmountCents, arcaVatMode } = resolveIvaAmounts(amountDecimal, ivaRate, appliesVat, ivaMode)

  // Fase 1: reserva — ya queda trazable aunque la llamada a ARCA falle a mitad de camino.
  const reserved = await reserveEmission(workspaceId, idempotencyKey, {
    workspaceId, itemId: item.id, issuerId: issuer.id, issueDate, dueDate, concept,
    amount: storedAmount.toString(), currency: 'ARS', ivaRate: appliesVat ? ivaRate : null,
    arcaStatus: 'indeterminate', arcaIdempotencyKey: idempotencyKey, createdById: userId,
  })
  if (reserved.replay) return reserved.replay
  let invoice = reserved.invoice

  let outcome
  try {
    const arca = await getArcaClient(issuer)
    outcome = await arca.issue(
      {
        issuer: issuer.taxCondition,
        salesPoint: issuer.salesPoint,
        to: { condition: item.ivaCondition, cuit: item.taxId ? item.taxId.replace(/-/g, '') : undefined },
        items: buildArcaItems(issuer, arcaAmountCents, ivaRate, arcaVatMode),
        date: issueDate.toISOString().slice(0, 10),
      },
      { idempotencyKey },
    )
  } catch (err) {
    invoice = await prisma.financeInvoice.update({ where: { id: invoice.id }, data: arcaErrorData(err), include: INVOICE_INCLUDE })
    await logFinanceAudit({ workspaceId, entityType: 'invoice', entityId: invoice.id, action: 'update', userId, summary: `Emisión ARCA quedó indeterminada (error de conexión) para ${item.name}` })
    return invoice
  }

  const data = applyIssueOutcomeData(outcome)
  invoice = await prisma.financeInvoice.update({ where: { id: invoice.id }, data, include: INVOICE_INCLUDE })
  await logFinanceAudit({
    workspaceId, entityType: 'invoice', entityId: invoice.id, action: 'create', userId,
    summary: `Emitió ${invoiceLabel(invoice)} de ${item.name} vía ARCA (${issuer.name}) — ${data.arcaStatus}`,
  })
  return invoice
}

/**
 * Emite una nota de crédito (`all: true`, anula la factura original entera —
 * única modalidad soportada en v1, ver nota de alcance) o débito (monto
 * nuevo) contra ARCA, asociada a una factura original con CAE. Mismo patrón
 * de reserva-antes-de-llamar que emitArcaInvoice. `original` es la factura
 * que se corrige; `amountDecimal`/`ivaRate` ya vienen resueltos por el
 * caller (= los de `original` para una nota de crédito total).
 */
async function emitArcaNote({ workspaceId, userId, original, issuer, item, kind, concept, amountDecimal, ivaRate, ivaMode, idempotencyKey = crypto.randomUUID() }) {
  if (!issuer.active) throw businessError(400, 'Este emisor está desactivado')
  if (!original.cae) throw businessError(400, 'Esta factura todavía no tiene CAE — no se puede corregir.')
  if (original.kind !== 'invoice') throw businessError(400, 'Solo se puede emitir una nota sobre una factura, no sobre otra nota.')

  if (kind === 'credit_note') {
    // También las pendientes de confirmar: una nota 'indeterminate'/'conflict' puede
    // estar emitida en ARCA, y emitir otra anularía la factura dos veces.
    const existing = await prisma.financeInvoice.findFirst({
      where: { workspaceId, relatedInvoiceId: original.id, kind: 'credit_note', arcaStatus: { in: ['authorized', ...UNCERTAIN_ARCA_STATUSES] }, deletedAt: null },
    })
    if (existing?.arcaStatus === 'authorized') throw businessError(409, 'Esta factura ya tiene una nota de crédito emitida.')
    if (existing) throw businessError(409, 'Esta factura tiene una nota de crédito pendiente de confirmar con ARCA: reconciliala antes de emitir otra.')
  }

  // La nota de crédito es `all:true` (ARCA anula exactamente lo que autorizó
  // la original, sin desglose propio) — `amountDecimal` ahí ya es el monto
  // GUARDADO de la original (siempre el total, nunca el neto), no hay nada
  // que resolver. Solo la nota de débito manda items propios con un monto
  // tipeado fresco, igual que una factura nueva.
  const appliesVat = kind === 'debit_note' && issuer.taxCondition === 'responsable_inscripto'
  const { storedAmount, arcaAmountCents, arcaVatMode } = kind === 'debit_note'
    ? resolveIvaAmounts(amountDecimal, ivaRate, appliesVat, ivaMode)
    : { storedAmount: amountDecimal, arcaAmountCents: null, arcaVatMode: 'gross' }

  const voucher = await getIssuedVoucher(original, issuer)
  const forCoords = { salesPoint: voucher.salesPoint, voucherType: voucher.voucherType, number: voucher.number }

  const reserved = await reserveEmission(workspaceId, idempotencyKey, {
    workspaceId, itemId: item.id, issuerId: issuer.id, kind, relatedInvoiceId: original.id,
    issueDate: new Date(), dueDate: new Date(), concept,
    amount: storedAmount.toString(), currency: 'ARS', ivaRate: ivaRate ?? null,
    arcaStatus: 'indeterminate', arcaIdempotencyKey: idempotencyKey, createdById: userId,
  })
  if (reserved.replay) return reserved.replay
  let note = reserved.invoice

  let outcome
  try {
    const arca = await getArcaClient(issuer)
    if (kind === 'credit_note') {
      outcome = await arca.issueCreditNote({ for: forCoords, all: true }, { idempotencyKey })
    } else {
      const items = buildArcaItems(issuer, arcaAmountCents, ivaRate, arcaVatMode).map(i => ({ ...i, description: concept }))
      outcome = await arca.issueDebitNote({ for: forCoords, items }, { idempotencyKey })
    }
  } catch (err) {
    note = await prisma.financeInvoice.update({ where: { id: note.id }, data: arcaErrorData(err), include: INVOICE_INCLUDE })
    await logFinanceAudit({ workspaceId, entityType: 'invoice', entityId: note.id, action: 'update', userId, summary: `Emisión de nota quedó indeterminada (error de conexión) para ${item.name}` })
    return note
  }

  const data = applyIssueOutcomeData(outcome)
  note = await prisma.financeInvoice.update({ where: { id: note.id }, data, include: INVOICE_INCLUDE })
  await logFinanceAudit({
    workspaceId, entityType: 'invoice', entityId: note.id, action: 'create', userId,
    summary: `Emitió ${kind === 'credit_note' ? 'nota de crédito' : 'nota de débito'} de ${item.name} sobre ${invoiceLabel(original)} — ${data.arcaStatus}`,
  })
  return note
}

/**
 * Reconcilia una factura/nota que quedó 'indeterminate'/'conflict' (Etapa 5):
 * consulta `recover()` con la idempotencyKey ya guardada (nunca reintenta
 * `issue()` — ARCA ya tiene la reserva) y actualiza con el mismo patch que
 * una emisión fresca.
 */
async function reconcileInvoice(invoice, issuer) {
  let outcome
  try {
    const arca = await getArcaClient(issuer)
    outcome = await arca.recover(invoice.arcaIdempotencyKey)
  } catch (err) {
    return prisma.financeInvoice.update({ where: { id: invoice.id }, data: arcaErrorData(err), include: INVOICE_INCLUDE })
  }
  const data = applyIssueOutcomeData(outcome)
  return prisma.financeInvoice.update({ where: { id: invoice.id }, data, include: INVOICE_INCLUDE })
}

// POST /api/finanzas/invoices — sección 4.8 "Nueva factura". Con `issuerId`:
// emisión electrónica real contra ARCA (Etapa 2, ver emitArcaInvoice). Sin
// `issuerId`: factura informativa de siempre, número tipeado a mano.
async function createInvoice(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { itemId, issuerId, number, issueDate, dueDate, concept, amount, ivaRate, currency } = req.body

    if (!Number.isInteger(itemId)) return res.status(400).json({ error: 'Cliente requerido' })
    const item = await prisma.financeItem.findFirst({ where: { id: itemId, workspaceId, tracksAccount: true } })
    if (!item) return res.status(400).json({ error: 'Cliente no encontrado (el item tiene que estar marcado como cliente)' })
    if (!concept?.trim()) return res.status(400).json({ error: 'Concepto requerido' })

    const parsedIssue = parseDate(issueDate)
    const parsedDue = parseDate(dueDate)
    if (!parsedIssue) return res.status(400).json({ error: 'Fecha de emisión inválida' })
    if (!parsedDue) return res.status(400).json({ error: 'Fecha de vencimiento inválida' })

    let amountDecimal
    try { amountDecimal = toDecimal(amount) } catch { return res.status(400).json({ error: 'Monto inválido' }) }
    if (!amountDecimal.isFinite() || amountDecimal.lessThanOrEqualTo(0)) return res.status(400).json({ error: 'Monto inválido' })

    if (issuerId !== undefined && issuerId !== null) {
      if (!Number.isInteger(issuerId)) return res.status(400).json({ error: 'Emisor inválido' })
      const issuer = await prisma.financeIssuer.findFirst({ where: { id: issuerId, workspaceId } })
      if (!issuer) return res.status(400).json({ error: 'Emisor no encontrado' })

      const idempotencyKey = parseIdempotencyKey(req.body.idempotencyKey)
      const previous = await findByIdempotencyKey(workspaceId, idempotencyKey)
      if (previous) {
        const replayed = await replayEmission(previous, r => r.kind === 'invoice' && r.itemId === item.id)
        return res.status(200).json(shapeInvoice(replayed))
      }

      const invoice = await emitArcaInvoice({
        workspaceId, userId: req.user.userId, item, issuer,
        issueDate: parsedIssue, dueDate: parsedDue, concept: concept.trim(), amountDecimal, ivaRate,
        ivaMode: req.workspace.financeIvaMode, idempotencyKey,
      })
      return res.status(201).json(shapeInvoice(invoice))
    }

    if (!number?.trim()) return res.status(400).json({ error: 'Número requerido' })
    const invoice = await prisma.financeInvoice.create({
      data: {
        workspaceId, itemId, number: number.trim(), issueDate: parsedIssue, dueDate: parsedDue,
        concept: concept.trim(), amount: amountDecimal.toString(), currency: currency?.trim() || 'ARS',
        createdById: req.user.userId,
      },
      include: INVOICE_INCLUDE,
    })
    await logFinanceAudit({ workspaceId, entityType: 'invoice', entityId: invoice.id, action: 'create', userId: req.user.userId, entityLabel: `${invoiceLabel(invoice)} de ${item.name}` })
    res.status(201).json(shapeInvoice(invoice))
  } catch (err) { next(err) }
}

// PATCH /api/finanzas/invoices/:id — corregir una factura **informativa** (sin
// emisor ARCA): número, fechas, concepto y monto los tipeó una persona, así
// que corregirlos es editar un registro interno. Los adjuntos van por su
// propio endpoint y no pasan por acá.
async function updateInvoice(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeInvoice.findFirst({
      where: { id, workspaceId },
      include: { item: { select: { name: true } }, collections: { where: { deletedAt: null }, select: COLLECTION_SELECT } },
    })
    if (!existing) return res.status(404).json({ error: 'Factura no encontrada' })

    const { number, issueDate, dueDate, concept, amount } = req.body
    const touchesVoucher = number !== undefined || issueDate !== undefined || dueDate !== undefined || concept !== undefined || amount !== undefined
    // Comprobante legal ya autorizado por ARCA (tiene CAE) — amount/concept/
    // fechas/número quedan fijos. La única forma de "corregir" es una nota de
    // crédito (Etapa 4). Nota/adjuntos siguen editables libremente.
    if (existing.cae && touchesVoucher) {
      return res.status(409).json({ error: 'Esta factura ya tiene CAE — es un comprobante legal autorizado, no se puede editar. Emití una nota de crédito para corregirla.' })
    }
    // Pasó por ARCA pero todavía no tiene CAE (rejected/indeterminate/conflict):
    // tampoco se edita. El número y el monto son los que se le mandaron a ARCA,
    // y un `indeterminate` puede volver `authorized` al reconciliar (Etapa 5) —
    // editarlo a mano dejaría la fila distinta del comprobante que ARCA guardó.
    if (existing.issuerId && touchesVoucher) {
      return res.status(409).json({ error: 'Esta factura se emitió por ARCA — no se edita a mano. Si quedó pendiente de confirmar, reconciliá con ARCA; si la rechazó, eliminá esta y cargá una nueva.' })
    }

    const data = {}
    if (number !== undefined) { if (!number.trim()) return res.status(400).json({ error: 'Número requerido' }); data.number = number.trim() }
    if (concept !== undefined) { if (!concept.trim()) return res.status(400).json({ error: 'Concepto requerido' }); data.concept = concept.trim() }
    if (issueDate !== undefined) { const d = parseDate(issueDate); if (!d) return res.status(400).json({ error: 'Fecha de emisión inválida' }); data.issueDate = d }
    if (dueDate !== undefined) { const d = parseDate(dueDate); if (!d) return res.status(400).json({ error: 'Fecha de vencimiento inválida' }); data.dueDate = d }
    if (amount !== undefined) {
      let amountDecimal
      try { amountDecimal = toDecimal(amount) } catch { return res.status(400).json({ error: 'Monto inválido' }) }
      if (!amountDecimal.isFinite() || amountDecimal.lessThanOrEqualTo(0)) return res.status(400).json({ error: 'Monto inválido' })
      // Bajar el monto por debajo de lo ya cobrado rompería el mismo invariante
      // que `resolveMovementFields` cuida al aplicar un cobro a una factura
      // ("el monto supera el saldo pendiente"): quedaría una factura cobrada de
      // más, con saldo negativo en la cuenta corriente del cliente.
      const collected = sumApplied(existing.collections)
      if (amountDecimal.lessThan(collected)) {
        return res.status(409).json({ error: `Esta factura ya tiene cobros aplicados por $ ${collected.toString()} — el monto no puede quedar por debajo.` })
      }
      data.amount = amountDecimal.toString()
    }

    const invoice = await prisma.financeInvoice.update({ where: { id }, data, include: INVOICE_INCLUDE })
    await logFinanceAudit({
      workspaceId, entityType: 'invoice', entityId: id, action: 'update', userId: req.user.userId,
      entityLabel: `${invoiceLabel(existing)} de ${existing.item.name}`, before: existing, after: invoice, fieldLabels: INVOICE_FIELD_LABELS,
    })
    res.json(shapeInvoice(invoice))
  } catch (err) { next(err) }
}

// DELETE /api/finanzas/invoices/:id — soft delete (reversible, ver 3.9).
// Bloqueado si ya tiene CAE: un comprobante legal autorizado no se "borra",
// ARCA no anula comprobantes (ver nota de crédito, Etapa 4). También si quedó
// pendiente de confirmar con ARCA: puede estar emitida, y borrarla escondería una
// factura real (y su reintento volvería a emitir).
async function deleteInvoice(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeInvoice.findFirst({ where: { id, workspaceId }, include: { item: { select: { name: true } } } })
    if (!existing) return res.status(404).json({ error: 'Factura no encontrada' })
    if (existing.cae) return res.status(409).json({ error: 'Esta factura ya tiene CAE — no se puede eliminar. Emití una nota de crédito para corregirla.' })
    if (existing.issuerId && UNCERTAIN_ARCA_STATUSES.includes(existing.arcaStatus)) {
      return res.status(409).json({ error: 'Esta factura está pendiente de confirmar con ARCA y puede haberse emitido. Reconciliala antes de eliminarla.' })
    }
    await prisma.financeInvoice.update({ where: { id }, data: { deletedAt: new Date(), deletedById: req.user.userId } })
    await logFinanceAudit({ workspaceId, entityType: 'invoice', entityId: id, action: 'delete', userId: req.user.userId, entityLabel: `${invoiceLabel(existing)} de ${existing.item.name}` })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/:id/restore
async function restoreInvoice(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeInvoice.findFirst({ where: { id, workspaceId, deletedAt: { not: null } }, include: { item: { select: { name: true } } } })
    if (!existing) return res.status(404).json({ error: 'Factura eliminada no encontrada' })
    await prisma.financeInvoice.update({ where: { id }, data: { deletedAt: null, deletedById: null } })
    await logFinanceAudit({ workspaceId, entityType: 'invoice', entityId: id, action: 'restore', userId: req.user.userId, entityLabel: `factura ${existing.number} de ${existing.item.name}` })
    const full = await prisma.financeInvoice.findUnique({ where: { id }, include: INVOICE_INCLUDE })
    res.json(shapeInvoice(full))
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/:id/credit-note — anula POR COMPLETO una
// factura con CAE (única modalidad soportada en v1: `all: true`, ver nota de
// alcance en emitArcaNote — ARCA acredita exactamente lo que autorizó la
// original, sin desglose de items propio).
async function createCreditNote(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const original = await prisma.financeInvoice.findFirst({ where: { id, workspaceId, deletedAt: null }, include: { issuer: true, item: true } })
    if (!original) return res.status(404).json({ error: 'Factura no encontrada' })
    if (!original.issuerId) return res.status(400).json({ error: 'Esta factura no se emitió por ARCA.' })

    // Antes que cualquier otra validación: el reintento de una nota ya emitida no tiene
    // que chocar con "esta factura ya tiene nota de crédito".
    const idempotencyKey = parseIdempotencyKey(req.body?.idempotencyKey)
    const previous = await findByIdempotencyKey(workspaceId, idempotencyKey)
    if (previous) {
      const replayed = await replayEmission(previous, r => r.kind === 'credit_note' && r.relatedInvoiceId === original.id)
      return res.status(200).json(shapeInvoice(replayed))
    }

    const concept = (req.body?.concept || '').trim() || `Anula ${invoiceLabel(original)}`
    const note = await emitArcaNote({
      workspaceId, userId: req.user.userId, original, issuer: original.issuer, item: original.item,
      kind: 'credit_note', concept, amountDecimal: toDecimal(original.amount), ivaRate: original.ivaRate,
      idempotencyKey,
    })
    res.status(201).json(shapeInvoice(note))
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/:id/debit-note — agrega un monto nuevo
// asociado a una factura con CAE ya emitida (ej. un cargo adicional).
async function createDebitNote(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const original = await prisma.financeInvoice.findFirst({ where: { id, workspaceId, deletedAt: null }, include: { issuer: true, item: true } })
    if (!original) return res.status(404).json({ error: 'Factura no encontrada' })
    if (!original.issuerId) return res.status(400).json({ error: 'Esta factura no se emitió por ARCA.' })

    const idempotencyKey = parseIdempotencyKey(req.body?.idempotencyKey)
    const previous = await findByIdempotencyKey(workspaceId, idempotencyKey)
    if (previous) {
      const replayed = await replayEmission(previous, r => r.kind === 'debit_note' && r.relatedInvoiceId === original.id)
      return res.status(200).json(shapeInvoice(replayed))
    }

    const { concept, amount, ivaRate } = req.body
    if (!concept?.trim()) return res.status(400).json({ error: 'Concepto requerido' })
    let amountDecimal
    try { amountDecimal = toDecimal(amount) } catch { return res.status(400).json({ error: 'Monto inválido' }) }
    if (!amountDecimal.isFinite() || amountDecimal.lessThanOrEqualTo(0)) return res.status(400).json({ error: 'Monto inválido' })
    const isResponsableInscripto = original.issuer.taxCondition === 'responsable_inscripto'
    if (isResponsableInscripto && !isValidArcaVatRate(ivaRate)) {
      return res.status(400).json({ error: 'Elegí una alícuota de IVA válida (0, 2.5, 5, 10.5, 21 o 27%)' })
    }

    const note = await emitArcaNote({
      workspaceId, userId: req.user.userId, original, issuer: original.issuer, item: original.item,
      kind: 'debit_note', concept: concept.trim(), amountDecimal, ivaRate: isResponsableInscripto ? ivaRate : null,
      ivaMode: req.workspace.financeIvaMode, idempotencyKey,
    })
    res.status(201).json(shapeInvoice(note))
  } catch (err) { next(err) }
}

// GET /api/finanzas/invoices/by-key/:key — para el modal que perdió la respuesta
// (corte, timeout): ¿se creó algo con esta clave? Solo lee, nunca emite ni reconcilia.
// `inFlight`: el pedido original todavía está hablando con ARCA, volver a preguntar.
async function getByIdempotencyKey(req, res, next) {
  try {
    const key = req.params.key
    if (!UUID_RE.test(key || '')) return res.status(400).json({ error: 'Clave de idempotencia inválida' })
    const row = await findByIdempotencyKey(req.workspace.id, key.toLowerCase())
    if (!row || row.deletedAt) return res.status(404).json({ error: 'No hay ningún comprobante con esta clave' })
    res.json({ ...shapeInvoice(row), inFlight: isInFlight(row) })
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/:id/reconcile — Etapa 5: para una factura/nota
// que quedó 'indeterminate'/'conflict', consulta recover() y actualiza.
async function reconcile(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = Number(req.params.id)
    const existing = await prisma.financeInvoice.findFirst({
      where: { id, workspaceId, deletedAt: null },
      include: { issuer: true, item: { select: { name: true } } },
    })
    if (!existing) return res.status(404).json({ error: 'Factura no encontrada' })
    if (!existing.issuerId || !existing.arcaIdempotencyKey) return res.status(400).json({ error: 'Esta factura no pasó por ARCA.' })
    if (!UNCERTAIN_ARCA_STATUSES.includes(existing.arcaStatus)) {
      return res.status(409).json({ error: 'Esta factura ya tiene un resultado definitivo de ARCA.' })
    }

    const updated = await reconcileInvoice(existing, existing.issuer)
    await logFinanceAudit({
      workspaceId, entityType: 'invoice', entityId: id, action: 'update', userId: req.user.userId,
      summary: `Reconcilió ${invoiceLabel(updated)} de ${existing.item.name} — ${updated.arcaStatus}`,
    })
    res.json(shapeInvoice(updated))
  } catch (err) { next(err) }
}

// ── Adjuntos (mismo flujo presign→PUT→confirm que Archivos, ver
// projectFiles.controller.js, pero FinanceAttachment habla directo con R2 sin
// pasar por ProjectFile — ver nota de diseño en el schema) ──────────────────

async function findInvoice(id, workspaceId) {
  return prisma.financeInvoice.findFirst({ where: { id, workspaceId, deletedAt: null } })
}

// POST /api/finanzas/invoices/:id/attachments/presign — { name, mimeType, sizeBytes }
async function presignAttachment(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const invoiceId = Number(req.params.id)
    const invoice = await findInvoice(invoiceId, workspaceId)
    if (!invoice) return res.status(404).json({ error: 'Factura no encontrada' })

    if (!objectStorage.isConfigured()) {
      return res.status(503).json({ error: 'La subida de archivos no está configurada en este workspace.', code: 'STORAGE_NOT_CONFIGURED' })
    }

    const name = (req.body?.name || '').trim().slice(0, 200)
    if (!name) return res.status(400).json({ error: 'Nombre de archivo requerido' })
    const mimeType = typeof req.body?.mimeType === 'string' && req.body.mimeType.trim() ? req.body.mimeType.trim() : 'application/octet-stream'
    if (isDangerousMime(mimeType)) return res.status(400).json({ error: 'Este tipo de archivo no está permitido.' })
    const declaredSize = Number(req.body?.sizeBytes)
    if (!Number.isInteger(declaredSize) || declaredSize <= 0) return res.status(400).json({ error: 'sizeBytes inválido' })
    if (declaredSize > MAX_FILE_BYTES) return res.status(413).json({ error: `El archivo supera el máximo permitido (${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB).` })

    const quotaError = await assertWithinQuota(workspaceId, declaredSize)
    if (quotaError) return res.status(413).json({ error: quotaError, code: 'STORAGE_QUOTA_EXCEEDED' })

    const objectKey = objectStorage.buildKey(`finance/${workspaceId}`, mimeType)
    const attachment = await prisma.financeAttachment.create({
      data: { workspaceId, invoiceId, name, mimeType, objectKey, sizeBytes: declaredSize, status: 'pending', uploadedById: req.user.userId },
    })
    const uploadUrl = await objectStorage.presignPut(objectKey, mimeType, { expiresIn: PRESIGN_EXPIRES_IN })
    res.status(201).json({ attachmentId: attachment.id, uploadUrl, expiresIn: PRESIGN_EXPIRES_IN })
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/:id/attachments/:attId/confirm
async function confirmAttachment(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const invoiceId = Number(req.params.id)
    const attId = Number(req.params.attId)
    const attachment = await prisma.financeAttachment.findFirst({ where: { id: attId, workspaceId, invoiceId } })
    if (!attachment) return res.status(404).json({ error: 'Adjunto no encontrado' })
    if (attachment.status !== 'pending') return res.status(409).json({ error: 'Este adjunto ya fue confirmado.' })

    async function reject(status, error, code) {
      await objectStorage.deleteObject(attachment.objectKey)
      await prisma.financeAttachment.delete({ where: { id: attachment.id } })
      res.status(status).json(code ? { error, code } : { error })
    }

    const head = await objectStorage.headObject(attachment.objectKey)
    if (!head) return reject(400, 'No se encontró el archivo subido. Probá de nuevo.', 'UPLOAD_NOT_FOUND')
    if (head.size > MAX_FILE_BYTES) return reject(413, `El archivo supera el máximo permitido (${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB).`)

    const headerBuf = await objectStorage.getObjectHead(attachment.objectKey, 32)
    const mimeType = detectImageType(headerBuf) || (detectDocumentType(headerBuf) === 'pdf' ? 'application/pdf' : null) || attachment.mimeType
    if (isDangerousMime(mimeType)) return reject(400, 'Este tipo de archivo no está permitido.')

    const updated = await prisma.financeAttachment.update({
      where: { id: attachment.id },
      data: { status: 'ready', sizeBytes: head.size, mimeType, confirmedAt: new Date() },
    })
    res.json(updated)
  } catch (err) { next(err) }
}

// DELETE /api/finanzas/invoices/:id/attachments/:attId
async function deleteAttachment(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const invoiceId = Number(req.params.id)
    const attId = Number(req.params.attId)
    const attachment = await prisma.financeAttachment.findFirst({ where: { id: attId, workspaceId, invoiceId, deletedAt: null } })
    if (!attachment) return res.status(404).json({ error: 'Adjunto no encontrado' })
    await prisma.financeAttachment.update({ where: { id: attId }, data: { deletedAt: new Date(), deletedById: req.user.userId } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// GET /api/finanzas/invoices/:id/attachments/:attId/download
async function downloadAttachment(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const invoiceId = Number(req.params.id)
    const attId = Number(req.params.attId)
    const attachment = await prisma.financeAttachment.findFirst({ where: { id: attId, workspaceId, invoiceId, status: 'ready', deletedAt: null } })
    if (!attachment || !attachment.objectKey) return res.status(404).json({ error: 'Adjunto no encontrado' })

    const { body, contentLength } = await objectStorage.getObjectStream(attachment.objectKey)
    res.setHeader('Content-Type', attachment.mimeType || 'application/octet-stream')
    if (contentLength != null) res.setHeader('Content-Length', contentLength)
    res.setHeader('Content-Disposition', safeContentDisposition(attachment.name, { type: 'attachment' }))
    body.on('error', next)
    body.pipe(res)
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/download-zip — { ids: [invoiceId,...] } — descarga
// en lote de facturas tildadas (sección 4.5b): un .zip con el PDF oficial y los
// adjuntos listos de cada una. Con R2 es un trabajo en segundo plano (202 + jobId,
// ver services/financeExport.service.js); sin R2 (desarrollo) se arma en el momento.
async function downloadZip(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))]
    if (ids.length === 0) return res.status(400).json({ error: 'Nada seleccionado para descargar' })
    if (ids.length > MAX_ZIP_ENTRIES) return res.status(413).json({ error: `Se puede descargar hasta ${MAX_ZIP_ENTRIES} facturas por vez.` })

    if (objectStorage.isConfigured()) {
      const count = await prisma.financeInvoice.count({ where: { id: { in: ids }, workspaceId, deletedAt: null } })
      if (count === 0) return res.status(404).json({ error: 'No se encontraron facturas' })
      const job = await prisma.financeExportJob.create({
        data: { workspaceId, userId: req.user.userId, invoiceIds: ids, total: count },
      })
      setImmediate(() => financeExport.runInvoiceExport(job.id))
      return res.status(202).json({ job: shapeExportJob(job) })
    }

    const invoices = await financeExport.loadInvoices(workspaceId, ids)
    const dedupe = financeExport.makeDedupe()
    const pdfEntries = await financeExport.renderPdfEntries(invoices, req.workspace.slug, dedupe)
    const empty = financeExport.emptyZipError(invoices, pdfEntries)
    if (empty) return res.status(502).json({ error: empty })

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', safeContentDisposition(financeExport.ZIP_NAME, { type: 'attachment' }))
    const archive = archiver('zip', { zlib: { level: 6 } })
    archive.on('warning', () => {})
    archive.on('error', err => { if (!res.headersSent) next(err); else res.destroy(err) })
    archive.pipe(res)
    await financeExport.fillArchive(archive, invoices, pdfEntries, dedupe)
  } catch (err) { next(err) }
}

function shapeExportJob(job) {
  return {
    id: job.id, status: job.status, total: job.total, done: job.done, skipped: job.skipped,
    fileSize: job.fileSize, errorMsg: job.status === 'failed' ? job.errorMsg : null,
    expiresAt: job.expiresAt, createdAt: job.createdAt,
  }
}

// Los zips son de quien los pidió: el where lleva siempre workspace + usuario.
const ownExports = req => ({ workspaceId: req.workspace.id, userId: req.user.userId })

// GET /api/finanzas/invoices/exports — los zips de la persona de las últimas 24 h.
async function listExports(req, res, next) {
  try {
    const jobs = await prisma.financeExportJob.findMany({
      where: { ...ownExports(req), createdAt: { gt: new Date(Date.now() - financeExport.EXPORT_TTL_MS) } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    })
    res.json({ jobs: jobs.map(shapeExportJob) })
  } catch (err) { next(err) }
}

// GET /api/finanzas/invoices/exports/:id — estado y progreso (polling de la pantalla).
async function getExport(req, res, next) {
  try {
    const job = await prisma.financeExportJob.findFirst({ where: { id: Number(req.params.id), ...ownExports(req) } })
    if (!job) return res.status(404).json({ error: 'No se encontró la descarga' })
    res.json({ job: shapeExportJob(job) })
  } catch (err) { next(err) }
}

// GET /api/finanzas/invoices/exports/:id/download — URL firmada de 5 min para bajarlo.
// La navegación del browser la sigue directo a R2 (no es un XHR, así que no hay CORS).
async function downloadExport(req, res, next) {
  try {
    const job = await prisma.financeExportJob.findFirst({ where: { id: Number(req.params.id), ...ownExports(req) } })
    if (!job) return res.status(404).json({ error: 'No se encontró la descarga' })
    if (job.status !== 'completed' || !job.objectKey) return res.status(409).json({ error: 'El zip todavía no está listo' })
    if (job.expiresAt && job.expiresAt < new Date()) return res.status(410).json({ error: 'El zip venció: volvé a pedirlo' })
    const url = await objectStorage.presignGet(job.objectKey, { filename: financeExport.ZIP_NAME, contentType: 'application/zip' })
    res.json({ url })
  } catch (err) { next(err) }
}

// POST /api/finanzas/invoices/send-email — { ids: [invoiceId,...] } — sección
// 4.5b "Enviar por mail" (al mail del cliente, usando el envío de mails del sistema).
async function sendEmail(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))]
    if (ids.length === 0) return res.status(400).json({ error: 'Nada seleccionado para enviar' })

    const invoices = await prisma.financeInvoice.findMany({
      where: { id: { in: ids }, workspaceId, deletedAt: null },
      include: { item: { select: { name: true, email: true } }, attachments: { where: { deletedAt: null, status: 'ready' } } },
    })
    if (invoices.length === 0) return res.status(404).json({ error: 'No se encontraron facturas' })
    const emails = new Set(invoices.map(i => i.item.email).filter(Boolean))
    if (emails.size === 0) return res.status(400).json({ error: 'El cliente no tiene mail cargado' })
    if (emails.size > 1) return res.status(400).json({ error: 'Las facturas seleccionadas son de clientes distintos' })

    const to = [...emails][0]
    await sendInvoicesEmail(to, invoices, { workspaceId, workspaceName: req.workspace.name, slug: req.workspace.slug })

    await logFinanceAudit({
      workspaceId, entityType: 'invoice', entityId: invoices[0].id, action: 'update', userId: req.user.userId,
      summary: `Envió por mail ${invoices.length > 1 ? `${invoices.length} facturas` : `la factura ${invoices[0].number}`} a ${to}`,
    })

    res.json({ ok: true, sentTo: to, count: invoices.length })
  } catch (err) { next(err) }
}

// _test: la suite contra Postgres real (tests/db) prueba la idempotencia con pedidos simultáneos.
module.exports = {
  listInvoices, createInvoice, updateInvoice, deleteInvoice, restoreInvoice,
  createCreditNote, createDebitNote, reconcile, getByIdempotencyKey,
  presignAttachment, confirmAttachment, deleteAttachment, downloadAttachment, downloadZip, listExports, getExport, downloadExport, sendEmail,
  _test: { reserveEmission },
  INVOICE_INCLUDE, shapeInvoice,
}
