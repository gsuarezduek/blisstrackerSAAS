const { getMonthlyRates, isValidMonth } = require('../../lib/dollarRates')

const MAX_MONTHS = 360

/**
 * GET /finanzas/dollar-rates?months=2026-11,2026-12 — dólar blue, promedio de
 * la venta de cada mes (ver lib/dollarRates.js). Lo usa el total "Integrado"
 * de Ingresos/Egresos para pasar a pesos lo que está en dólares.
 */
async function listDollarRates(req, res, next) {
  try {
    const raw = String(req.query.months || '').split(',').map(s => s.trim()).filter(Boolean)
    const months = [...new Set(raw)]
    if (months.length === 0) return res.status(400).json({ error: 'Indicá al menos un mes (months=YYYY-MM)' })
    if (months.length > MAX_MONTHS) return res.status(400).json({ error: `Como máximo ${MAX_MONTHS} meses` })
    if (!months.every(isValidMonth)) return res.status(400).json({ error: 'Mes inválido: el formato es YYYY-MM' })
    const rates = await getMonthlyRates(months, { kind: 'blue' })
    res.json({ kind: 'blue', rates })
  } catch (err) { next(err) }
}

module.exports = { listDollarRates }
