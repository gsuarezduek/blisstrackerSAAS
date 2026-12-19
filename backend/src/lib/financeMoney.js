/**
 * Aritmética de dinero de Finanzas — SIEMPRE con `Prisma.Decimal` (nunca
 * `Number`/float) para honrar la precisión exacta que pide el spec (hasta 8
 * decimales para BTC). `Prisma.Decimal` es la misma clase (`decimal.js`) que
 * usa el Prisma Client para serializar los campos `Decimal` del schema — nos
 * la reexporta `@prisma/client`, no hace falta una lib aparte.
 */
const { Prisma } = require('@prisma/client')
const { Decimal } = Prisma

/** Escala (decimales) a redondear según la moneda de la cuenta del movimiento. */
function decimalsForCurrency(currency) {
  return currency === 'BTC' ? 8 : 2
}

function toDecimal(value) {
  if (value instanceof Decimal) return value
  return new Decimal(value ?? 0)
}

function roundForCurrency(value, currency) {
  return toDecimal(value).toDecimalPlaces(decimalsForCurrency(currency), Decimal.ROUND_HALF_UP)
}

/** baseAmount × percentage / 100, redondeado a la escala de `currency`. */
function computeTaxAmount(baseAmount, percentage, currency) {
  const raw = toDecimal(baseAmount).times(toDecimal(percentage)).dividedBy(100)
  return roundForCurrency(raw, currency)
}

/**
 * Cuánto cancela un cobro de la deuda del cliente: lo que entró a la cuenta
 * (`amount`) + lo que el cliente retuvo (`withholdingAmount`, retenciones de
 * Ganancias/IVA/IIBB que paga al fisco a nuestro nombre). Lo retenido no es
 * plata en el banco ni un ingreso, pero salda la factura igual. Todo cálculo
 * de "cobrado" de una factura o de la cuenta corriente pasa por acá; los
 * saldos de cuentas e Ingresos siguen usando `amount` solo.
 */
function appliedAmount(movement) {
  // Un cobro en otra moneda que su factura cancela lo que se cargó con la
  // cotización (`invoiceAppliedAmount`, ya en la moneda de la factura).
  if (movement.invoiceAppliedAmount != null) return toDecimal(movement.invoiceAppliedAmount)
  return toDecimal(movement.amount).plus(toDecimal(movement.withholdingAmount || 0))
}

/** Suma `appliedAmount` de una lista de cobros. */
function sumApplied(movements) {
  return (movements || []).reduce((s, m) => s.plus(appliedAmount(m)), toDecimal(0))
}

/** `select` de los cobros de una factura: lo mínimo para `appliedAmount`. */
const COLLECTION_SELECT = { amount: true, withholdingAmount: true, invoiceAppliedAmount: true }

/**
 * Reparte `total` entre partes en proporción a `weights`, redondeando a la
 * escala de `currency`; la última se lleva el resto para que la suma dé exacto.
 * Lo usa un pago en varios cheques imputado a una factura de otra moneda.
 */
function splitProportionally(total, weights, currency) {
  const t = toDecimal(total)
  const sum = weights.reduce((s, w) => s.plus(toDecimal(w)), toDecimal(0))
  let assigned = toDecimal(0)
  return weights.map((w, i) => {
    if (i === weights.length - 1) return t.minus(assigned)
    const part = roundForCurrency(t.times(toDecimal(w)).dividedBy(sum), currency)
    assigned = assigned.plus(part)
    return part
  })
}

module.exports = { Decimal, toDecimal, decimalsForCurrency, roundForCurrency, computeTaxAmount, appliedAmount, sumApplied, COLLECTION_SELECT, splitProportionally }
