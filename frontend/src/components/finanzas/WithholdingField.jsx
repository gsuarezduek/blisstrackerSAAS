import { useEffect, useState } from 'react'
import { fmtMoney } from '../../utils/format'

const input = 'w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

const round2 = n => Math.round(n * 100) / 100

// Lo que falta para cubrir el pendiente de la factura: pendiente − monto
// recibido. Sin factura de referencia (cobro "a cuenta") no hay sugerencia.
export function suggestWithholding(headroom, amount) {
  if (headroom == null || !(Number(amount) > 0)) return null
  return Math.max(0, round2(Number(headroom) - Number(amount)))
}

// Estado de "Tiene retenciones". Mientras la persona no toque el monto de las
// retenciones, sigue a la sugerencia (si cambia el monto recibido o la
// factura, se recalcula); en cuanto lo edita, queda lo que escribió.
// `initial` es lo ya guardado (editar un cobro): arranca tildado y editado,
// para no pisar lo que se había cargado.
export function useWithholding({ initial, suggested }) {
  const hasInitial = Number(initial) > 0
  const [checked, setChecked] = useState(hasInitial)
  const [value, setValue] = useState(hasInitial ? String(Number(initial)) : '')
  const [edited, setEdited] = useState(hasInitial)

  useEffect(() => {
    if (!checked || edited) return
    setValue(suggested != null ? String(suggested) : '')
  }, [checked, edited, suggested])

  return {
    checked, value,
    toggle(next) {
      setChecked(next)
      // Al volver a tildar, arranca de nuevo desde la sugerencia.
      if (next) setEdited(false)
    },
    change(v) { setValue(v); setEdited(true) },
    // Lo que se manda al backend: 0 = sin retenciones (lo guarda como null).
    amount: checked ? (Number(value) || 0) : 0,
  }
}

// "Tiene retenciones" de un cobro de un cliente: el cliente pagó menos porque
// retuvo impuestos (Ganancias, IVA, IIBB…) que paga al fisco a nuestro nombre.
// Lo retenido no entra a la cuenta, pero salda la factura igual que lo cobrado.
// `headroom` (opcional) es el pendiente de la factura elegida: con él se
// muestra cuánto cancela el cobro en total.
export default function WithholdingField({ withholding, amount, headroom, currency = 'ARS' }) {
  const total = round2((Number(amount) || 0) + withholding.amount)
  const exceeds = headroom != null && total > round2(Number(headroom))

  return (
    <div>
      <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer select-none">
        <input type="checkbox" className="rounded border-gray-300 dark:border-gray-600 text-primary-600 focus:ring-primary-500"
          checked={withholding.checked} onChange={e => withholding.toggle(e.target.checked)} />
        Tiene retenciones
      </label>
      {withholding.checked && (
        <div className="mt-2 bg-gray-50 dark:bg-gray-900/40 rounded-xl p-3 space-y-1.5">
          <label className="block text-xs font-medium text-gray-600 dark:text-gray-400">Monto de las retenciones</label>
          <input type="number" step="any" min="0" className={input} value={withholding.value}
            onChange={e => withholding.change(e.target.value)} placeholder="0" aria-label="Monto de las retenciones" />
          {headroom != null ? (
            <p className={`text-xs ${exceeds ? 'text-red-500' : 'text-gray-500 dark:text-gray-400'}`}>
              Recibido {fmtMoney(Number(amount) || 0, currency)} + retenciones {fmtMoney(withholding.amount, currency)} = {fmtMoney(total, currency)}
              {exceeds ? ` · supera el pendiente de la factura (${fmtMoney(headroom, currency)})` : ` de ${fmtMoney(headroom, currency)} pendientes`}
            </p>
          ) : (
            <p className="text-xs text-gray-500 dark:text-gray-400">Cancela deuda del cliente junto con lo recibido, pero no entra a la cuenta.</p>
          )}
        </div>
      )}
    </div>
  )
}
