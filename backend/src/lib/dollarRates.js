const axios = require('axios')
const { Prisma } = require('@prisma/client')
const prisma = require('./prisma')

// Cotización del dólar por mes, para mostrar en pesos un total que mezcla ARS
// y USD (Finanzas → Ingresos/Egresos, "Integrado"). Decisión del usuario (dic
// 2026): **dólar blue, promedio del mes, automático**. El promedio es de la
// **venta** de los días con cotización del mes (en el mes en curso, de lo que
// va del mes).
//
// Fuente: api.argentinadatos.com, que devuelve la serie diaria completa en un
// solo pedido (~5.800 días desde 2011, ~0,5 MB). Se guarda un promedio por mes
// en `ExchangeRateMonth` (global, sin workspaceId: es el mismo dato para
// todos) y se refresca solo cuando alguien lo pide, sin cron:
//   - un mes que falta se busca;
//   - un mes todavía abierto (el en curso, o uno recién cerrado cuyo último día
//     puede no haber estado publicado) se vuelve a buscar si el dato tiene más
//     de REFRESH_MS;
//   - un mes ya cerrado (se trajo pasados 2 días del fin de mes) no cambia más.
// Entre dos intentos pasan al menos RETRY_MS, salga bien o mal: un mes sin
// datos (anterior a la serie, o el 1° de un mes antes de la primera
// cotización) no dispara un pedido por cada visita. Si la fuente no responde,
// se devuelve lo que ya está guardado.

const SOURCES = {
  blue: 'https://api.argentinadatos.com/v1/cotizaciones/dolares/blue',
}
const REFRESH_MS = 6 * 60 * 60 * 1000
const RETRY_MS = 10 * 60 * 1000
const FINAL_AFTER_MS = 2 * 24 * 60 * 60 * 1000
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const lastAttempt = new Map() // kind → timestamp del último pedido a la fuente
const inFlight = new Map()    // kind → promesa del refresco en curso

function isValidMonth(m) {
  return typeof m === 'string' && MONTH_RE.test(m)
}

function nextMonthStart(month) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 1)) // Date.UTC normaliza el mes 12 → enero siguiente
}

/** Un mes ya no cambia si se lo trajo con el mes cerrado y su último día publicado. */
function isFinal(row) {
  return new Date(row.fetchedAt).getTime() >= nextMonthStart(row.month).getTime() + FINAL_AFTER_MS
}

/**
 * Serie diaria → promedio de la venta por mes. Pura (para tests).
 * Descarta renglones con fecha o venta inválidas; si un día viene repetido,
 * queda el último.
 */
function monthlyAverages(series) {
  const byDay = new Map()
  for (const row of Array.isArray(series) ? series : []) {
    const day = row?.fecha
    const sell = Number(row?.venta)
    if (typeof day !== 'string' || !DAY_RE.test(day) || !Number.isFinite(sell) || sell <= 0) continue
    byDay.set(day, String(row.venta))
  }
  const months = new Map()
  for (const day of [...byDay.keys()].sort()) {
    const month = day.slice(0, 7)
    const acc = months.get(month) || { sum: new Prisma.Decimal(0), days: 0, firstDate: day, lastDate: day }
    acc.sum = acc.sum.plus(byDay.get(day))
    acc.days += 1
    acc.lastDate = day
    months.set(month, acc)
  }
  const out = new Map()
  for (const [month, acc] of months) {
    out.set(month, { average: acc.sum.dividedBy(acc.days).toDecimalPlaces(2), days: acc.days, firstDate: acc.firstDate, lastDate: acc.lastDate })
  }
  return out
}

/** ¿Hace falta ir a la fuente para responder por estos meses? */
function needsRefresh(months, rowsByMonth, now) {
  const current = currentMonth(now)
  return months.some(month => {
    if (month > current) return false // futuro: no hay qué buscar
    const row = rowsByMonth.get(month)
    if (!row) return true
    return !isFinal(row) && now.getTime() - new Date(row.fetchedAt).getTime() > REFRESH_MS
  })
}

function currentMonth(now) {
  // El mes en Buenos Aires (UTC-3), que es el de las fechas de la serie.
  return new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 7)
}

async function refresh(kind, now) {
  const res = await axios.get(SOURCES[kind], { timeout: 15000 })
  const averages = monthlyAverages(res.data)
  if (averages.size === 0) throw new Error('La serie de cotizaciones vino vacía')

  const existing = await prisma.exchangeRateMonth.findMany({ where: { kind } })
  const existingByMonth = new Map(existing.map(r => [r.month, r]))
  const toCreate = []
  const toUpdate = []
  for (const [month, avg] of averages) {
    const row = existingByMonth.get(month)
    const data = { average: avg.average.toString(), days: avg.days, firstDate: avg.firstDate, lastDate: avg.lastDate, fetchedAt: now }
    if (!row) toCreate.push({ kind, month, ...data })
    else if (!isFinal(row)) toUpdate.push({ id: row.id, data })
  }
  if (toCreate.length) await prisma.exchangeRateMonth.createMany({ data: toCreate, skipDuplicates: true })
  for (const { id, data } of toUpdate) await prisma.exchangeRateMonth.update({ where: { id }, data })
}

/**
 * Cotización de cada mes pedido: `{ [month]: { rate, days, from, to, partial,
 * estimatedFrom } }`. Un mes posterior al último con datos (un movimiento
 * fechado más adelante, o los primeros días de un mes) usa el último promedio
 * conocido y lo dice en `estimatedFrom`. Un mes anterior a la serie no
 * aparece. Nunca lanza por la fuente: si no responde, se usa lo guardado.
 */
async function getMonthlyRates(months, { kind = 'blue', now = new Date() } = {}) {
  if (!SOURCES[kind]) throw new Error(`Cotización desconocida: ${kind}`)
  const wanted = [...new Set(months)].filter(isValidMonth).sort()
  if (wanted.length === 0) return {}

  const load = () => prisma.exchangeRateMonth.findMany({ where: { kind }, orderBy: { month: 'asc' } })
  let rows = await load()
  const byMonth = () => new Map(rows.map(r => [r.month, r]))

  const last = lastAttempt.get(kind) || 0
  if (needsRefresh(wanted, byMonth(), now) && now.getTime() - last > RETRY_MS) {
    if (!inFlight.has(kind)) {
      lastAttempt.set(kind, now.getTime())
      inFlight.set(kind, refresh(kind, now)
        .catch(err => console.error(`[dollarRates] no se pudo actualizar la cotización ${kind}:`, err.message))
        .finally(() => inFlight.delete(kind)))
    }
    await inFlight.get(kind)
    rows = await load()
  }

  const map = byMonth()
  const current = currentMonth(now)
  const out = {}
  for (const month of wanted) {
    let row = map.get(month)
    let estimatedFrom = null
    if (!row) {
      // El último mes con datos anterior al pedido, solo si el pedido es posterior a toda la serie.
      const latest = rows[rows.length - 1]
      if (!latest || latest.month > month) continue
      row = latest
      estimatedFrom = latest.month
    }
    out[month] = {
      rate: row.average.toString(),
      days: row.days,
      from: row.firstDate,
      to: row.lastDate,
      partial: !estimatedFrom && month === current,
      estimatedFrom,
    }
  }
  return out
}

function _resetForTests() {
  lastAttempt.clear()
  inFlight.clear()
}

module.exports = { getMonthlyRates, monthlyAverages, needsRefresh, isFinal, currentMonth, isValidMonth, _resetForTests }
