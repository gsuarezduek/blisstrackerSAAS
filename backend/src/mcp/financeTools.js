const { z } = require('zod')
const { toDecimal } = require('../lib/financeMoney')
const { todayString, DEFAULT_TZ } = require('../utils/dates')

// Tools de Finanzas (`finanzas_*`) — SOLO LECTURA a propósito: ninguna carga,
// edita, borra ni factura (lo verifica tests/unit/mcpFinanceTools.test.js). Pegan
// a los mismos GET que usa la app, así que el acceso (flag `finanzas` + admin/owner
// o rol habilitado) lo resuelve el router, no este archivo.
//
// Las listas se recortan acá: los endpoints devuelven el período ENTERO con sus
// relaciones (impuestos, respuesta cruda de ARCA, avatares) porque la app filtra y
// ordena en el cliente. Los totales se calculan sobre todo lo encontrado, no sobre
// las filas que entran en `limit`.
//
// Los importes viajan como string (Decimal) y las sumas se hacen con Decimal: nunca
// se suman monedas distintas.

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

// Mes en curso con la zona por defecto (el catálogo no conoce la del workspace).
const currentMonth = () => todayString(DEFAULT_TZ).slice(0, 7)

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7)
}

function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

// Se valida acá porque GET /movements y /extras IGNORAN una fecha inválida: el
// agente recibiría todo el historial creyendo que filtró.
function isRealDate(value) {
  const d = new Date(`${value}T12:00:00Z`)
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}
const dateParam = description => z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato YYYY-MM-DD')
  .refine(isRealDate, 'Esa fecha no existe')
  .optional().describe(description)
const monthParam = description => z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Formato YYYY-MM').optional().describe(description)
const currencyParam = z.string().regex(/^[A-Z]{2,6}$/, 'En mayúsculas, ej. ARS').optional().describe('ARS (default), USD o BTC. Una moneda por llamada: nunca se mezclan')
const limitParam = z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Filas a devolver (default ${DEFAULT_LIMIT}, máximo ${MAX_LIMIT}). Los totales cuentan todas, entren o no`)

const day = value => (value ? new Date(value).toISOString().slice(0, 10) : null)
const str = value => (value == null ? null : String(value))
const ok = data => ({ status: 200, data })

// Suma `amountOf(row)` por moneda. Devuelve { ARS: '…', USD: '…' }.
function sumByCurrency(rows, currencyOf, amountOf) {
  const totals = {}
  for (const row of rows) {
    const currency = currencyOf(row) || 'ARS'
    totals[currency] = (totals[currency] || toDecimal(0)).plus(amountOf(row))
  }
  return Object.fromEntries(Object.entries(totals).map(([c, v]) => [c, v.toString()]))
}

function paged(rows, limit = DEFAULT_LIMIT) {
  return { total: rows.length, returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) }
}

function compactMovement(m) {
  return {
    id: m.id,
    type: m.type,
    date: day(m.date),
    item: m.item ? { id: m.item.id, name: m.item.name } : null,
    category: m.category?.name ?? null,
    account: m.account?.name ?? null,
    amount: str(m.amount),
    currency: m.account?.currency ?? null,
    ...(m.note ? { note: m.note } : {}),
    ...(m.invoice ? { invoice: { id: m.invoice.id, number: m.invoice.number } } : {}),
    ...(m.accountApplication ? { appliedTo: m.accountApplication } : {}),
    ...(m.withholdingAmount != null ? { withholding: str(m.withholdingAmount) } : {}),
    ...(m.check ? { check: { number: m.check.number, status: m.check.status, collectionDate: day(m.check.estimatedCollectionDate) } } : {}),
    // Egreso que generó solo un impuesto de otro movimiento.
    ...(m.sourceMovementId ? { taxOfMovementId: m.sourceMovementId } : {}),
  }
}

// Lo que falta cobrar de una factura. Cero si no se cobra (nota, anulada,
// rechazada por ARCA) o si ya está paga.
const COLLECTABLE = ['pending', 'partial', 'overdue']
function invoicePending(inv) {
  if (!COLLECTABLE.includes(inv.status)) return toDecimal(0)
  return toDecimal(inv.amount).minus(toDecimal(inv.credited || 0)).minus(toDecimal(inv.collected || 0))
}

// Mismo signo que `signedAmount` (customers.controller.js): la nota de crédito
// resta y lo que ARCA rechazó nunca existió.
function invoiceSigned(inv) {
  if (inv.arcaStatus === 'rejected') return toDecimal(0)
  return inv.kind === 'credit_note' ? toDecimal(inv.amount).negated() : toDecimal(inv.amount)
}

// Días de atraso de lo que falta cobrar. Va aparte de `status` porque una factura
// vencida con un cobro parcial es 'partial', no 'overdue' (computeInvoiceStatus):
// mirando solo el estado, el agente la pasaría por alto.
function daysOverdue(inv) {
  if (!inv.dueDate || invoicePending(inv).lessThanOrEqualTo(0)) return 0
  const today = Date.parse(`${todayString(DEFAULT_TZ)}T12:00:00Z`)
  return Math.max(0, Math.round((today - Date.parse(`${day(inv.dueDate)}T12:00:00Z`)) / 86400000))
}

function compactInvoice(inv) {
  const overdue = daysOverdue(inv)
  return {
    id: inv.id,
    number: inv.number ?? null,
    kind: inv.kind,
    ...(inv.item ? { customer: { id: inv.item.id, name: inv.item.name } } : {}),
    ...(inv.issuer ? { issuer: { id: inv.issuer.id, name: inv.issuer.name } } : {}),
    concept: inv.concept,
    issueDate: day(inv.issueDate),
    dueDate: day(inv.dueDate),
    amount: str(inv.amount),
    currency: inv.currency || 'ARS',
    collected: str(inv.collected),
    pending: invoicePending(inv).toString(),
    status: inv.status,
    ...(overdue ? { daysOverdue: overdue } : {}),
    ...(inv.arcaStatus ? { arcaStatus: inv.arcaStatus } : {}),
  }
}

const financeTools = [
  // ── Resumen y evolución ──────────────────────────────────────────────────
  {
    name: 'finanzas_summary',
    description: 'Finanzas → Resumen de un mes en una moneda: total de ingresos y de egresos, resultado (ingresos − egresos) y el detalle por categoría con su porcentaje. Las transferencias entre cuentas no cuentan. Punto de partida para "¿cómo cerró el mes?". Solo lectura.',
    inputSchema: { month: monthParam('YYYY-MM; default el mes en curso (que está incompleto)'), currency: currencyParam },
    run: async ({ month, currency }, call) => {
      const res = await call('GET', '/finanzas/summary/breakdown', { query: { month: month || currentMonth(), currency } })
      if (res.status >= 400) return res
      const { income, expense } = res.data
      return ok({ ...res.data, result: toDecimal(income?.total || 0).minus(toDecimal(expense?.total || 0)).toString() })
    },
  },
  {
    name: 'finanzas_monthly_evolution',
    description: 'Ingresos, egresos y diferencia mes a mes en una moneda. Para ver tendencias o comparar períodos. Un mes sin movimientos no aparece. Solo lectura.',
    inputSchema: {
      fromMonth: monthParam('Primer mes, YYYY-MM; default 11 meses antes de toMonth'),
      toMonth:   monthParam('Último mes, YYYY-MM; default el mes en curso'),
      currency:  currencyParam,
    },
    request: ({ fromMonth, toMonth, currency }) => {
      const last = toMonth || currentMonth()
      return {
        method: 'GET', path: '/finanzas/summary/chart',
        query: { from: `${fromMonth || shiftMonth(last, -11)}-01`, to: lastDayOf(last), currency },
      }
    },
  },
  {
    name: 'finanzas_invoiced_vs_collected',
    description: 'Facturado vs. cobrado a clientes, mes a mes, en una moneda. Facturado neto de notas de crédito; cobrado sin los cheques pendientes. Si el facturado le gana al cobrado varios meses seguidos, la deuda de los clientes está creciendo. Solo lectura.',
    inputSchema: {
      month:    monthParam('Último mes de la serie, YYYY-MM; default el mes en curso'),
      months:   z.number().int().min(1).max(24).optional().describe('Cuántos meses (default 12)'),
      currency: currencyParam,
      issuerId: z.number().int().optional().describe('Solo una entidad de facturación (id de finanzas_entities)'),
    },
    request: ({ month, ...query }) => ({ method: 'GET', path: '/finanzas/summary/invoicing', query: { month: month || currentMonth(), ...query } }),
  },
  {
    name: 'finanzas_entities',
    description: 'El mes por entidad de facturación (razón social / CUIT de la agencia): cuánto facturó, y cuánto entró y salió por sus cuentas. `crossCollections` son cobros de una factura de una entidad que entraron en la cuenta de otra. Solo lectura.',
    inputSchema: { month: monthParam('YYYY-MM; default el mes en curso'), currency: currencyParam },
    request: ({ month, currency }) => ({ method: 'GET', path: '/finanzas/summary/entities', query: { month: month || currentMonth(), currency } }),
  },
  {
    name: 'finanzas_dollar_rates',
    description: 'Dólar blue, promedio de la venta de cada mes: la cotización con la que la app integra pesos y dólares. Usala si te piden un total integrado (cada movimiento en dólares con el promedio de SU mes) y aclará siempre la cotización que usaste. BTC no se convierte. Solo lectura.',
    inputSchema: { months: z.array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Formato YYYY-MM')).min(1).max(36).describe('Meses, YYYY-MM') },
    request: ({ months }) => ({ method: 'GET', path: '/finanzas/dollar-rates', query: { months: months.join(',') } }),
  },

  // ── Saldos ───────────────────────────────────────────────────────────────
  {
    name: 'finanzas_balances',
    description: 'Finanzas → Saldos: cuánta plata hay HOY. Por cuenta: `disponible`, `fondos` (invertido en esa cuenta) y cheques pendientes; y `totalsByCurrency`, donde `total` = disponible + fondos y las cuentas de inversión a largo plazo van aparte en `inversion`. Los cheques pendientes todavía no son plata disponible. `incomePeriod`/`expensePeriod` son de from/to; los saldos son siempre los actuales, no los de esa fecha. Solo lectura.',
    inputSchema: {
      from: dateParam('YYYY-MM-DD: desde cuándo contar la actividad; default el 1° del mes en curso'),
      to:   dateParam('YYYY-MM-DD'),
    },
    request: ({ from, to }) => ({
      method: 'GET', path: '/finanzas/balances',
      query: { from: from || (to ? undefined : `${currentMonth()}-01`), to },
    }),
  },
  {
    name: 'finanzas_checks_list',
    description: 'Cheques recibidos, por fecha de cobro estimada. Por default los pendientes (en cartera): todavía no entraron a ninguna cuenta. Solo lectura: acreditar o rechazar un cheque se hace en la app.',
    inputSchema: { status: z.enum(['pending', 'credited', 'rejected', 'all']).optional().describe('Default "pending"'), limit: limitParam },
    run: async ({ status = 'pending', limit }, call) => {
      const res = await call('GET', '/finanzas/checks', { query: { status: status === 'all' ? undefined : status } })
      if (res.status >= 400) return res
      const { rows, ...page } = paged(res.data, limit)
      return ok({
        ...page,
        totalsByCurrency: sumByCurrency(res.data, c => c.movement?.account?.currency, c => c.movement?.amount || 0),
        checks: rows.map(c => ({
          id: c.id,
          number: c.number,
          status: c.status,
          collectionDate: day(c.estimatedCollectionDate),
          amount: str(c.movement?.amount),
          currency: c.movement?.account?.currency ?? null,
          from: c.movement?.item ? { id: c.movement.item.id, name: c.movement.item.name } : null,
          movementId: c.movementId,
          ...(c.movement?.invoice ? { invoice: c.movement.invoice } : {}),
          ...(c.creditedAt ? { creditedAt: day(c.creditedAt), creditedAccount: c.creditedAccount?.name ?? null } : {}),
          ...(c.rejectedAt ? { rejectedAt: day(c.rejectedAt) } : {}),
        })),
      })
    },
  },

  // ── Movimientos ──────────────────────────────────────────────────────────
  {
    name: 'finanzas_movements_list',
    description: 'Finanzas → Ingresos y Egresos, del más nuevo al más viejo, con filtros. **Sin from ni to trae solo el mes en curso**: para buscar más atrás (ej. el último pago de alguien) pasá `from`. `totals` suma todo lo encontrado por moneda, incluidos los cheques que todavía no se cobraron, que se detallan en `pendingChecks`. Para totales por categoría usá finanzas_summary, que es más liviana. Solo lectura.',
    inputSchema: {
      type:       z.enum(['income', 'expense']).optional().describe('income = ingresos, expense = egresos; omitido = los dos'),
      from:       dateParam('YYYY-MM-DD'),
      to:         dateParam('YYYY-MM-DD'),
      search:     z.string().optional().describe('Nombre del cliente, proveedor o concepto (item)'),
      itemId:     z.number().int().optional().describe('ID exacto del item (el de un cliente es el de finanzas_customers_list)'),
      categoryId: z.number().int().optional().describe('ID de finanzas_catalog'),
      accountId:  z.number().int().optional().describe('ID de finanzas_catalog'),
      limit:      limitParam,
    },
    run: async ({ limit, ...filters }, call) => {
      const period = filters.from || filters.to
        ? { from: filters.from ?? null, to: filters.to ?? null }
        : { from: `${currentMonth()}-01`, to: lastDayOf(currentMonth()) }
      const res = await call('GET', '/finanzas/movements', {
        query: { ...filters, from: period.from ?? undefined, to: period.to ?? undefined },
      })
      if (res.status >= 400) return res
      const currencyOf = m => m.account?.currency
      const totalOf = list => sumByCurrency(list, currencyOf, m => m.amount)
      const { rows, ...page } = paged(res.data, limit)
      return ok({
        period,
        ...page,
        totals: {
          income: totalOf(res.data.filter(m => m.type === 'income')),
          expense: totalOf(res.data.filter(m => m.type === 'expense')),
          pendingChecks: totalOf(res.data.filter(m => m.check?.status === 'pending')),
        },
        movements: rows.map(compactMovement),
      })
    },
  },
  {
    name: 'finanzas_catalog',
    description: 'Las cuentas (banco, billetera, caja…) con su moneda y entidad, y las categorías de ingresos y egresos: sirve para resolver los ids que piden los filtros de finanzas_movements_list. Los saldos están en finanzas_balances. Solo lectura.',
    inputSchema: {},
    run: async (_args, call) => {
      const [accounts, categories] = await Promise.all([
        call('GET', '/finanzas/accounts'),
        call('GET', '/finanzas/categories'),
      ])
      if (accounts.status >= 400) return accounts
      if (categories.status >= 400) return categories
      return ok({
        accounts: accounts.data.map(a => ({
          id: a.id, name: a.name, type: a.type, currency: a.currency, balanceGroup: a.balanceGroup, active: a.active,
          issuer: a.issuer ? { id: a.issuer.id, name: a.issuer.name } : null,
        })),
        categories: categories.data.map(c => ({ id: c.id, name: c.name, type: c.type, active: c.active })),
      })
    },
  },

  // ── Clientes y facturas ──────────────────────────────────────────────────
  {
    name: 'finanzas_customers_list',
    description: 'Cuenta corriente de los clientes activos: facturado, cobrado y saldo de cada uno, por moneda. Saldo positivo = nos debe; negativo = tiene saldo a favor. `status`: overdue (tiene una factura vencida sin ningún cobro), pending (debe; puede tener vencida una cobrada en parte), current (al día). Para "¿quién me debe?" usá `onlyWithBalance` y `sort: "balance"`. Ojo: el `id` es del cliente en Finanzas, NO es el projectId. Solo lectura.',
    inputSchema: {
      search:          z.string().optional().describe('Nombre o razón social'),
      onlyWithBalance: z.boolean().optional().describe('Solo los que tienen saldo distinto de cero'),
      sort:            z.enum(['name', 'balance']).optional().describe('balance = vencidos primero, después por saldo. Default "name"'),
    },
    request: ({ onlyWithBalance, ...query }) => ({
      method: 'GET', path: '/finanzas/customers', query: { ...query, onlyWithBalance: onlyWithBalance ? 'true' : undefined },
    }),
  },
  {
    name: 'finanzas_customers_aging',
    description: 'Antigüedad de la deuda de los clientes activos, por moneda y tramo de vencimiento (al día, 1–30, 31–60, 61–90, más de 90 días), con qué clientes hay en cada tramo. Los cobros a cuenta ya están descontados de lo más viejo. Es la fuente correcta para "cuánto nos deben y hace cuánto". Solo lectura.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/finanzas/customers/aging' }),
  },
  {
    name: 'finanzas_customer_get',
    description: 'La ficha de un cliente en Finanzas: datos fiscales y de contacto, servicio contratado, notas, proyecto vinculado, saldo por moneda, métricas (días promedio de cobro, último pago) y sus facturas más nuevas. Solo lectura.',
    inputSchema: { customerId: z.number().int().describe('ID de finanzas_customers_list (no es el projectId)'), limit: limitParam },
    run: async ({ customerId, limit }, call) => {
      const res = await call('GET', `/finanzas/customers/${customerId}`)
      if (res.status >= 400) return res
      const { invoices = [], counts: _counts, ...customer } = res.data
      const { rows, ...page } = paged(invoices, limit)
      return ok({ ...customer, invoices: { ...page, rows: rows.map(compactInvoice) } })
    },
  },
  {
    name: 'finanzas_customer_ledger',
    description: 'El movimiento de la cuenta corriente de un cliente en orden cronológico: facturas, notas y cobros con el saldo acumulado después de cada uno. `openingBalance` es el saldo anterior a `from`. Una moneda por vez; `currencies` dice cuáles tiene. Sirve para explicar de dónde sale un saldo. Solo lectura.',
    inputSchema: {
      customerId: z.number().int().describe('ID de finanzas_customers_list (no es el projectId)'),
      from:       dateParam('YYYY-MM-DD; default todo el historial'),
      to:         dateParam('YYYY-MM-DD'),
      currency:   z.string().regex(/^[A-Z]{2,6}$/).optional().describe('Default la primera que tenga el cliente (ARS, USD, BTC)'),
    },
    run: async ({ customerId, currency, ...query }, call) => {
      const res = await call('GET', `/finanzas/customers/${customerId}/ledger`, { query: { ...query, currency } })
      if (res.status >= 400) return res
      return ok({
        ...res.data,
        // El endpoint cae en otra moneda si el cliente no tiene la pedida.
        ...(currency && res.data.currency !== currency ? { warning: `El cliente no tiene movimientos en ${currency}: esto es ${res.data.currency}.` } : {}),
        rows: (res.data.rows || []).map(({ attachments: _attachments, ...row }) => ({ ...row, date: day(row.date), ...(row.checkDate ? { checkDate: day(row.checkDate) } : {}) })),
      })
    },
  },
  {
    name: 'finanzas_invoices_list',
    description: 'Facturas y notas de crédito/débito, de la más nueva a la más vieja. `status`: pending, partial (cobrada en parte, aunque esté vencida), overdue (vencida y sin ningún cobro), paid, cancelled (anulada por nota de crédito), rejected (ARCA la rechazó: no vale), credit_note, debit_note. Para encontrar TODAS las vencidas mirá `daysOverdue`, no solo el status overdue. `invoiced` es el total neto por moneda y `pending` lo que falta cobrar de estas facturas SIN descontar los cobros a cuenta: para la deuda real usá finanzas_customers_aging. Solo lectura: emitir, anular o mandar facturas se hace en la app.',
    inputSchema: {
      customerId: z.number().int().optional().describe('ID de finanzas_customers_list'),
      status:     z.enum(['pending', 'partial', 'overdue', 'paid', 'cancelled', 'rejected', 'credit_note', 'debit_note']).optional(),
      from:       dateParam('YYYY-MM-DD, por fecha de emisión'),
      to:         dateParam('YYYY-MM-DD, por fecha de emisión'),
      issuerId:   z.number().int().optional().describe('Entidad que la emitió (id de finanzas_entities)'),
      search:     z.string().optional().describe('Número o concepto'),
      limit:      limitParam,
    },
    run: async ({ customerId, limit, ...query }, call) => {
      const res = await call('GET', '/finanzas/invoices', { query: { ...query, itemId: customerId } })
      if (res.status >= 400) return res
      const { rows, ...page } = paged(res.data, limit)
      return ok({
        ...page,
        totals: {
          invoiced: sumByCurrency(res.data, i => i.currency, invoiceSigned),
          pending: sumByCurrency(res.data, i => i.currency, invoicePending),
        },
        invoices: rows.map(compactInvoice),
      })
    },
  },

  // ── Extras y Pendientes ──────────────────────────────────────────────────
  {
    name: 'finanzas_extras_list',
    description: 'Finanzas → Extras: trabajos fuera del abono, con su total, cómo se reparte (agencia, proveedor, equipo), las cuotas cobradas y por cobrar, y lo ya pagado a cada persona del equipo. Lo que cobra cada persona es información sensible. Solo lectura.',
    inputSchema: {
      customerId: z.number().int().optional().describe('ID de finanzas_customers_list'),
      status:     z.enum(['in_progress', 'finished', 'collected']).optional().describe('En curso, terminado o cobrado'),
      payments:   z.enum(['pending', 'complete']).optional().describe('pending = le queda alguna cuota por cobrar'),
      from:       dateParam('YYYY-MM-DD'),
      to:         dateParam('YYYY-MM-DD'),
      limit:      limitParam,
    },
    run: async ({ customerId, limit, ...query }, call) => {
      const res = await call('GET', '/finanzas/extras', { query: { ...query, itemId: customerId } })
      if (res.status >= 400) return res
      const { rows, ...page } = paged(res.data, limit)
      return ok({
        ...page,
        extras: rows.map(e => ({
          id: e.id,
          date: day(e.date),
          customer: e.item ? { id: e.item.id, name: e.item.name } : null,
          action: e.action,
          status: e.status,
          total: str(e.total),
          companyAmount: str(e.companyAmount),
          providerAmount: str(e.providerAmount),
          teamAmount: str(e.teamAmount),
          teamPaidAmount: str(e.teamPaidAmount),
          teamPaid: e.teamPaid,
          ...(e.notes ? { notes: e.notes } : {}),
          payments: (e.payments || []).map(p => ({
            number: p.number, amount: str(p.amount), collected: !!p.movementId,
            ...(p.movement ? { collectedAt: day(p.movement.date) } : {}),
          })),
          teamPayouts: (e.teamPayouts || []).map(p => ({
            name: p.user?.name ?? null, amount: str(p.movement?.amount), currency: p.movement?.account?.currency ?? null, date: day(p.movement?.date),
          })),
        })),
      })
    },
  },
  {
    name: 'finanzas_tasks_list',
    description: 'Finanzas → Pendientes: lo que hay que resolver ahora. Junta las tareas cargadas a mano con las que arma el sistema (`origin`): cheques por vencer o rechazados, facturas vencidas por cliente, extras por cobrar o por pagar al equipo, próximas acciones y facturas sin confirmar en ARCA. No son tareas del Dashboard: no uses las tools task_* con estos ids. `amount` viene sin moneda: confirmala en la factura o el cliente antes de citarlo. Para saber cuánto se debe usá finanzas_customers_aging, no esta lista. Solo lectura.',
    inputSchema: {},
    run: async (_args, call) => {
      const res = await call('GET', '/finanzas/tasks')
      if (res.status >= 400) return res
      return ok({
        total: res.data.length,
        tasks: res.data.map(t => ({
          id: t.id,
          title: t.title,
          ...(t.detail ? { detail: t.detail } : {}),
          origin: t.origin || 'manual',
          date: day(t.date),
          amount: str(t.amount),
          customer: t.item ? { id: t.item.id, name: t.item.name } : null,
          responsible: t.responsible?.name ?? null,
        })),
      })
    },
  },
]

module.exports = { financeTools }
