import { useEffect, useState, useCallback } from 'react'
import api from '../../api/client'
import { fmtMoney } from '../../utils/format'
import MovementsFilterBar, { emptyMovementFilters, movementDateParams } from './MovementsFilterBar'
import MovementsTable from './MovementsTable'
import EditMovementModal from './EditMovementModal'
import { needsIntegratedTotal, usdMonths, integratedTotal } from './integratedTotal'
import { monthLabel } from './financeMonths'

// Pestaña Ingresos/Egresos (sección 4.1) — mismo componente para ambas,
// filtrado por `type`. `accounts/categories/items/taxes` llegan ya cargados
// desde Finanzas.jsx (datos compartidos con el modal "+ Cargar").
export default function MovementsTab({ type, accounts, categories, items, taxes, onDataChange, refreshKey }) {
  const [filters, setFilters] = useState(emptyMovementFilters)
  const [movements, setMovements] = useState(null)
  const [editing, setEditing] = useState(null)

  const load = useCallback(async () => {
    const params = { type, ...movementDateParams(filters) }
    if (filters.search) params.search = filters.search
    if (filters.categoryId) params.categoryId = filters.categoryId
    if (filters.accountId) params.accountId = filters.accountId
    const res = await api.get('/finanzas/movements', { params })
    setMovements(res.data)
  }, [type, filters])

  useEffect(() => { load() }, [load, refreshKey])

  // Dólar blue promedio de cada mes con movimientos en dólares, solo si el
  // período mezcla pesos y dólares (ver integratedTotal.js). `null` mientras
  // carga, `false` si no se pudo obtener.
  const [rates, setRates] = useState(null)
  const showIntegrated = needsIntegratedTotal(movements)
  const monthsKey = showIntegrated ? usdMonths(movements).join(',') : ''
  useEffect(() => {
    if (!monthsKey) return
    let cancelled = false
    setRates(null)
    api.get('/finanzas/dollar-rates', { params: { months: monthsKey } })
      .then(res => { if (!cancelled) setRates(res.data.rates) })
      .catch(() => { if (!cancelled) setRates(false) })
    return () => { cancelled = true }
  }, [monthsKey])

  function handleSaved() {
    setEditing(null)
    load()
    onDataChange?.()
  }

  // Suma por moneda (no se mezclan ARS/USD/BTC en un solo total) — la cuenta
  // de cada movimiento ya viaja incluida en la respuesta.
  const totalsByCurrency = {}
  // Retenciones de los cobros del período: no son ingreso (no entraron a la
  // cuenta) y por eso van aparte del total, como dato para la liquidación.
  const withholdingsByCurrency = {}
  for (const m of movements || []) {
    const cur = m.account?.currency || 'ARS'
    totalsByCurrency[cur] = (totalsByCurrency[cur] || 0) + Number(m.amount)
    if (Number(m.withholdingAmount) > 0) withholdingsByCurrency[cur] = (withholdingsByCurrency[cur] || 0) + Number(m.withholdingAmount)
  }

  return (
    <div>
      <MovementsFilterBar filters={filters} onChange={setFilters} categories={categories.filter(c => c.type === type)} accounts={accounts} />

      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-4">
        <div className="flex items-center justify-between mb-4">
          <div>
            <p className="text-xs text-gray-400 uppercase tracking-wide">Total {type === 'income' ? 'ingresos' : 'egresos'}</p>
            {movements && Object.keys(totalsByCurrency).length > 0 ? (
              <p className="text-xl font-bold text-gray-900 dark:text-white">
                {Object.entries(totalsByCurrency).map(([cur, amt]) => fmtMoney(amt, cur)).join(' · ')}
              </p>
            ) : (
              <p className="text-xl font-bold text-gray-900 dark:text-white">{movements ? fmtMoney(0, 'ARS') : '—'}</p>
            )}
            {showIntegrated && <IntegratedTotalLine movements={movements} rates={rates} />}
            {Object.keys(withholdingsByCurrency).length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Retenciones sufridas: {Object.entries(withholdingsByCurrency).map(([cur, amt]) => fmtMoney(amt, cur)).join(' · ')}
              </p>
            )}
          </div>
          <p className="text-xs text-gray-400">{movements ? `${movements.length} movimiento${movements.length === 1 ? '' : 's'}` : ''}</p>
        </div>

        {movements === null ? (
          <p className="text-center text-sm text-gray-400 py-10">Cargando…</p>
        ) : (
          <MovementsTable movements={movements} onEdit={setEditing} />
        )}
      </div>

      {editing && (
        <EditMovementModal movement={editing} accounts={accounts} categories={categories} items={items} taxes={taxes}
          onClose={() => setEditing(null)} onSaved={handleSaved} />
      )}
    </div>
  )
}

const shortMonth = key => monthLabel(key).replace(/^(\S{3})\S*/, m => m.slice(0, 3).toLowerCase())

// "Integrado en pesos: $ X" + con qué dólar se convirtió. Con un solo mes dice
// la cotización; con varios, el detalle va en el title (no entra en una línea).
function IntegratedTotalLine({ movements, rates }) {
  if (rates === null) return <p className="text-sm text-gray-400 mt-1">Integrado en pesos: calculando…</p>
  if (rates === false) return <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">No se pudo obtener la cotización del dólar blue para el total integrado.</p>

  const { total, months, missing, excluded } = integratedTotal(movements, rates)
  if (total === null) {
    return <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Sin cotización del dólar blue para {missing.map(monthLabel).join(', ')}: no se puede integrar el total.</p>
  }

  const detail = months.map(r => `${monthLabel(r.month)}: $ ${Number(r.rate).toLocaleString('es-AR', { maximumFractionDigits: 2 })}${r.partial ? ' (lo que va del mes)' : ''}${r.estimatedFrom ? ` (todavía sin cotización, se usó la de ${monthLabel(r.estimatedFrom)})` : ''}`).join('\n')
  let how
  if (months.length === 1) {
    const r = months[0]
    how = r.estimatedFrom
      ? `USD al blue promedio de ${shortMonth(r.estimatedFrom)} (${shortMonth(r.month)} todavía sin cotización): ${fmtMoney(r.rate, 'ARS')}`
      : `USD al blue promedio de ${shortMonth(r.month)}${r.partial ? ' (lo que va del mes)' : ''}: ${fmtMoney(r.rate, 'ARS')}`
  } else {
    how = `USD al blue promedio de cada mes (${shortMonth(months[0].month)} a ${shortMonth(months[months.length - 1].month)})`
  }

  return (
    <div className="mt-1" title={detail}>
      <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">Integrado en pesos: {fmtMoney(total, 'ARS')}</p>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {how}{excluded.length > 0 ? ` · sin ${excluded.join(', ')}` : ''}
      </p>
    </div>
  )
}
