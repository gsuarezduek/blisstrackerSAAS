// Antigüedad de lo que deben los clientes. Lo usan Finanzas → Clientes (barra de
// antigüedad, customers.controller.js) y el Scorecard de EOS (métrica automática
// `clientes_deuda_30`, eosAutoScorecard.service.js): un solo criterio de deuda.

const { Decimal, toDecimal, appliedAmount, sumApplied, sumCredited } = require('./financeMoney')

const AGING_BUCKETS = [
  { key: 'current',  label: 'Al día',         maxDays: 0 },
  { key: 'd1_30',    label: '1–30 días',      maxDays: 30 },
  { key: 'd31_60',   label: '31–60 días',     maxDays: 60 },
  { key: 'd61_90',   label: '61–90 días',     maxDays: 90 },
  { key: 'd90_plus', label: 'Más de 90 días', maxDays: Infinity },
]
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Reparte lo que debe cada cliente por antigüedad de vencimiento. Pura (la
 * usa el endpoint y se testea sola).
 *
 * Por cliente y moneda: cada factura/ND aporta su pendiente (monto − lo
 * cobrado imputado a ella − lo que anularon sus notas de crédito). Una NC se
 * descuenta de **su** factura (la anulada sale de los tramos, no le resta a la
 * más vieja); una NC sin su factura en la lista queda como crédito suelto. Los
 * cobros "a cuenta" y lo
 * cobrado de más en una factura son crédito sin factura, y se aplican **a lo
 * más viejo primero** (FIFO por vencimiento) — así la suma de los tramos da
 * el saldo del cliente, no el bruto de facturas impagas. Un cliente con saldo
 * a favor no aparece. Las rechazadas por ARCA no pesan (mismo criterio que
 * `signedAmount`). Lo cobrado incluye cheques pendientes, igual que el saldo.
 *
 * @param {Array} items   clientes con `invoices[{ id?, relatedInvoiceId?, amount, kind, arcaStatus, currency, dueDate, collections[{amount, withholdingAmount?}], corrections? }]`
 * @param {Array} onAccount cobros a cuenta `{ itemId, amount, withholdingAmount?, currency }`
 * @param {Date} today   hoy a mediodía UTC
 */
function computeAging(items, onAccount, today) {
  const onAccountByItem = new Map()
  for (const mv of onAccount) {
    const key = `${mv.itemId}|${mv.currency}`
    onAccountByItem.set(key, (onAccountByItem.get(key) || toDecimal(0)).plus(appliedAmount(mv)))
  }

  const byCurrency = new Map()
  const bucketsFor = (currency) => {
    if (!byCurrency.has(currency)) {
      byCurrency.set(currency, AGING_BUCKETS.map(b => ({ key: b.key, label: b.label, amount: toDecimal(0), customers: new Map() })))
    }
    return byCurrency.get(currency)
  }

  for (const item of items) {
    const perCurrency = new Map()
    const slot = (cur) => {
      if (!perCurrency.has(cur)) perCurrency.set(cur, { debits: [], credit: onAccountByItem.get(`${item.id}|${cur}`) || toDecimal(0) })
      return perCurrency.get(cur)
    }
    for (const [key, amount] of onAccountByItem) if (key.startsWith(`${item.id}|`)) slot(key.split('|')[1]).credit = amount
    // Facturas que descuentan sus propias NC (vía `corrections`): esas NC no
    // vuelven a contar como crédito suelto.
    const creditedHere = new Set(item.invoices.filter(i => i.id != null && i.kind === 'invoice' && i.arcaStatus !== 'rejected').map(i => i.id))
    for (const inv of item.invoices) {
      if (inv.arcaStatus === 'rejected') continue
      const c = slot(inv.currency || 'ARS')
      const amount = toDecimal(inv.amount)
      if (inv.kind === 'credit_note') {
        if (inv.relatedInvoiceId == null || !creditedHere.has(inv.relatedInvoiceId)) c.credit = c.credit.plus(amount)
        continue
      }
      const collected = sumApplied(inv.collections)
      const pending = amount.minus(collected).minus(sumCredited(inv.corrections))
      if (pending.greaterThan(0)) c.debits.push({ dueDate: new Date(inv.dueDate), pending })
      else c.credit = c.credit.plus(pending.negated())
    }

    for (const [currency, c] of perCurrency) {
      c.debits.sort((a, b) => a.dueDate - b.dueDate)
      let credit = c.credit
      const buckets = bucketsFor(currency)
      for (const d of c.debits) {
        let pending = d.pending
        if (credit.greaterThan(0)) {
          const used = Decimal.min(credit, pending)
          pending = pending.minus(used)
          credit = credit.minus(used)
        }
        if (pending.lessThanOrEqualTo(0)) continue
        const days = Math.floor((today - d.dueDate) / DAY_MS)
        const idx = AGING_BUCKETS.findIndex(b => days <= b.maxDays)
        const bucket = buckets[idx]
        bucket.amount = bucket.amount.plus(pending)
        const prev = bucket.customers.get(item.id)
        bucket.customers.set(item.id, { id: item.id, name: item.name, amount: (prev?.amount || toDecimal(0)).plus(pending) })
      }
    }
  }

  return [...byCurrency.entries()]
    .map(([currency, buckets]) => {
      const total = buckets.reduce((t, b) => t.plus(b.amount), toDecimal(0))
      return {
        currency, total: total.toString(),
        buckets: buckets.map(b => ({
          key: b.key, label: b.label, amount: b.amount.toString(),
          customers: [...b.customers.values()].sort((x, y) => y.amount.comparedTo(x.amount)).map(x => ({ ...x, amount: x.amount.toString() })),
        })),
      }
    })
    .filter(c => Number(c.total) > 0)
    .sort((a, b) => (a.currency === 'ARS' ? -1 : b.currency === 'ARS' ? 1 : a.currency.localeCompare(b.currency)))
}

const ymd = d => new Date(d).toISOString().slice(0, 10)

/**
 * Clientes con deuda vencida hace MÁS de 30 días tal como estaba al cierre de `day`
 * ("YYYY-MM-DD"): solo pesan los comprobantes emitidos y los cobros fechados hasta ese
 * día, así una factura que se cobró después sigue contando en las semanas viejas.
 * El criterio de deuda es el de `computeAging`. Pura.
 *
 * @param {Array} items     como en computeAging, con `issueDate` en facturas y NC y `date` en cobros
 * @param {Array} onAccount cobros a cuenta, con `date`
 * @returns {Array<{ id, name, amounts: [{ currency, amount: number }] }>} el atraso más viejo primero
 */
function customersOverdue30At(items, onAccount, day) {
  const until = field => row => ymd(row[field]) <= day
  const asOf = items.map(item => ({
    ...item,
    invoices: item.invoices.filter(until('issueDate')).map(inv => ({
      ...inv,
      collections: (inv.collections || []).filter(until('date')),
      corrections: (inv.corrections || []).filter(until('issueDate')),
    })),
  }))
  const aging = computeAging(asOf, onAccount.filter(until('date')), new Date(`${day}T12:00:00Z`))

  const byCustomer = new Map()
  for (const { currency, buckets } of aging) {
    buckets.forEach((bucket, idx) => {
      if (bucket.key === 'current' || bucket.key === 'd1_30') return
      for (const c of bucket.customers) {
        const cur = byCustomer.get(c.id) || { id: c.id, name: c.name, worst: 0, totals: new Map() }
        cur.worst = Math.max(cur.worst, idx)
        cur.totals.set(currency, (cur.totals.get(currency) || toDecimal(0)).plus(c.amount))
        byCustomer.set(c.id, cur)
      }
    })
  }
  return [...byCustomer.values()]
    .sort((a, b) => (b.worst - a.worst) || a.name.localeCompare(b.name))
    .map(({ id, name, totals }) => ({
      id, name, amounts: [...totals].map(([currency, amount]) => ({ currency, amount: amount.toNumber() })),
    }))
}

module.exports = { AGING_BUCKETS, computeAging, customersOverdue30At }
