// Total "Integrado en pesos" de Ingresos/Egresos: lo que está en dólares se
// pasa a pesos con el **dólar blue, promedio del mes de cada movimiento**
// (decisión del usuario, dic 2026; las cotizaciones las da
// GET /finanzas/dollar-rates, ver backend lib/dollarRates.js). Los totales por
// moneda se siguen mostrando: esto se suma abajo, no los reemplaza.

const movementCurrency = m => m.account?.currency || 'ARS'
const movementMonth = m => String(m.date).slice(0, 7) // las fechas se guardan a las 12:00 UTC

/**
 * ¿Tiene sentido un total integrado? Solo si el período mezcla pesos y
 * dólares. Con una sola moneda el total ya es uno; BTC no se convierte.
 */
export function needsIntegratedTotal(movements) {
  const currencies = new Set((movements || []).map(movementCurrency))
  return currencies.has('ARS') && currencies.has('USD')
}

/** Meses ("YYYY-MM", ordenados) de los movimientos en dólares: los que hace falta cotizar. */
export function usdMonths(movements) {
  return [...new Set((movements || []).filter(m => movementCurrency(m) === 'USD').map(movementMonth))].sort()
}

/**
 * Suma en pesos: ARS tal cual, USD × el blue promedio de su mes. Devuelve
 * `{ total, months, missing, excluded }`: `months` son las cotizaciones usadas
 * (en orden), `missing` los meses en dólares sin cotización (si hay alguno, no
 * hay total: un número que deja afuera dólares engaña) y `excluded` las
 * monedas que no se convierten (BTC).
 */
export function integratedTotal(movements, rates) {
  let total = 0
  const used = new Map()
  const missing = new Set()
  const excluded = new Set()
  for (const m of movements || []) {
    const cur = movementCurrency(m)
    const amount = Number(m.amount)
    if (cur === 'ARS') total += amount
    else if (cur === 'USD') {
      const month = movementMonth(m)
      const rate = rates?.[month]
      if (!rate) { missing.add(month); continue }
      total += amount * Number(rate.rate)
      used.set(month, rate)
    } else excluded.add(cur)
  }
  return {
    total: missing.size ? null : total,
    months: [...used.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, rate]) => ({ month, ...rate })),
    missing: [...missing].sort(),
    excluded: [...excluded].sort(),
  }
}
