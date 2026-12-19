import { useEffect, useState } from 'react'
import { fmtMoney } from '../../utils/format'

const input = 'w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

// Cuánto "vale" cada moneda, solo para escribir la cotización al derecho:
// "1 USD = 1.200 ARS" y no "1 ARS = 0,00083 USD".
const STRENGTH = { BTC: 3, USD: 2, EUR: 2, ARS: 0 }
const strength = c => STRENGTH[c] ?? 1
const decimalsFor = c => (c === 'BTC' ? 8 : 2)
const round = (n, currency) => {
  const f = 10 ** decimalsFor(currency)
  return Math.round(n * f) / f
}

/**
 * La cotización se escribe como "1 {base} = X {quote}", con la moneda más
 * fuerte de base. Devuelve qué moneda es cada una.
 */
export function conversionPair(accountCurrency, invoiceCurrency) {
  return strength(invoiceCurrency) >= strength(accountCurrency)
    ? { base: invoiceCurrency, quote: accountCurrency }
    : { base: accountCurrency, quote: invoiceCurrency }
}

/** Cuánto cancela de la factura (en su moneda) un cobro de `total` en la moneda de la cuenta. */
export function convertToInvoice(total, rate, accountCurrency, invoiceCurrency) {
  const t = Number(total); const r = Number(rate)
  if (!(t > 0) || !(r > 0)) return null
  const { base } = conversionPair(accountCurrency, invoiceCurrency)
  return round(base === invoiceCurrency ? t / r : t * r, invoiceCurrency)
}

/** La cotización que da un cobro ya guardado (para editarlo). */
export function rateFrom(total, applied, accountCurrency, invoiceCurrency) {
  const t = Number(total); const a = Number(applied)
  if (!(t > 0) || !(a > 0)) return ''
  const { base } = conversionPair(accountCurrency, invoiceCurrency)
  const rate = base === invoiceCurrency ? t / a : a / t
  return String(Math.round(rate * 1e6) / 1e6)
}

/**
 * Estado de la cotización de un cobro imputado a una factura de otra moneda
 * que la cuenta. `total` es lo que cancela en la moneda de la cuenta (lo
 * recibido + las retenciones). `needed` = hay que pedirla; `applied` = lo que
 * se manda como `invoiceAppliedAmount` (null si falta la cotización).
 * `initial` (editar un cobro ya guardado): `{ accountCurrency, invoiceCurrency,
 * total, applied }` — su cotización vuelve cada vez que se vuelve a ese par de
 * monedas (las facturas llegan después del primer render).
 */
export function useInvoiceConversion({ accountCurrency, invoiceCurrency, total, initial }) {
  const needed = !!accountCurrency && !!invoiceCurrency && accountCurrency !== invoiceCurrency
  const pairKey = needed ? `${accountCurrency}>${invoiceCurrency}` : ''
  const initialKey = initial?.applied != null ? `${initial.accountCurrency}>${initial.invoiceCurrency}` : null
  const initialRate = initialKey ? rateFrom(initial.total, initial.applied, initial.accountCurrency, initial.invoiceCurrency) : ''
  const rateForPair = key => (key && key === initialKey ? initialRate : '')

  const [rate, setRate] = useState(() => rateForPair(pairKey))
  // Si cambia el par de monedas, la cotización anterior ya no sirve.
  const [lastPair, setLastPair] = useState(pairKey)
  useEffect(() => {
    if (pairKey === lastPair) return
    setLastPair(pairKey)
    setRate(rateForPair(pairKey))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairKey, lastPair])

  const applied = needed ? convertToInvoice(total, rate, accountCurrency, invoiceCurrency) : null
  return { needed, rate, setRate, applied, accountCurrency, invoiceCurrency }
}

// "Cotización" de un cobro en otra moneda que la factura: la persona carga el
// tipo de cambio del día y se muestra cuánto cancela de la factura.
export default function InvoiceConversionField({ conversion, headroom }) {
  if (!conversion.needed) return null
  const { accountCurrency, invoiceCurrency, rate, setRate, applied } = conversion
  const { base, quote } = conversionPair(accountCurrency, invoiceCurrency)
  const exceeds = applied != null && headroom != null && applied > round(Number(headroom), invoiceCurrency)

  return (
    <div className="bg-blue-50 dark:bg-blue-900/10 border border-blue-200 dark:border-blue-900/30 rounded-xl p-3 space-y-1.5">
      <p className="text-xs text-blue-800 dark:text-blue-300">
        La factura es en {invoiceCurrency} y la cuenta en {accountCurrency}: cargá la cotización para saber cuánto cancela.
      </p>
      <label className="block text-xs font-medium text-gray-600 dark:text-gray-400" htmlFor="invoice-conversion-rate">Cotización</label>
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">1 {base} =</span>
        <input id="invoice-conversion-rate" type="number" step="any" min="0" className={input} value={rate}
          onChange={e => setRate(e.target.value)} placeholder="0" />
        <span className="text-sm text-gray-600 dark:text-gray-400">{quote}</span>
      </div>
      {applied != null && (
        <p className={`text-xs ${exceeds ? 'text-red-500' : 'text-gray-600 dark:text-gray-400'}`}>
          Cancela {fmtMoney(applied, invoiceCurrency, { cents: true })} de la factura
          {headroom != null && (exceeds
            ? ` · supera el pendiente (${fmtMoney(headroom, invoiceCurrency, { cents: true })})`
            : ` de ${fmtMoney(headroom, invoiceCurrency, { cents: true })} pendientes`)}
        </p>
      )}
    </div>
  )
}
