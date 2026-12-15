import { useEffect, useState, useCallback } from 'react'
import api from '../../api/client'
import { fmtMoney } from '../../utils/format'
import AccountBalanceCard from './AccountBalanceCard'
import BalanceHistoryChart, { currencyLabel } from './charts/BalanceHistoryChart'
import AccountDetailPanel from './AccountDetailPanel'
import CreditCheckModal from './CreditCheckModal'
import { checkInvoiceLabel, checkGroupLabel } from './financeCatalog'

const input = 'border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })
}

function SummaryCard({ label, value, sub, dark, highlight }) {
  return (
    <div className={`rounded-2xl p-4 ${dark ? 'bg-gray-900 dark:bg-black text-white' : highlight ? 'bg-orange-50 dark:bg-orange-900/10 border border-orange-200 dark:border-orange-900/30' : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700'}`}>
      <p className={`text-xs ${dark ? 'text-gray-300' : 'text-gray-400'}`}>{label}</p>
      <p className={`text-lg font-bold ${dark ? 'text-white' : highlight ? 'text-orange-700 dark:text-orange-400' : 'text-gray-900 dark:text-white'}`}>{value}</p>
      {sub && <p className={`text-[11px] ${dark ? 'text-gray-400' : 'text-gray-400'}`}>{sub}</p>}
    </div>
  )
}

// "Evolución semanal": el total operativo (disponible + fondos) de UNA moneda
// a la vez, al cierre de cada semana — monedas distintas no se comparan en un
// mismo eje. Se ven solo las monedas con cuentas operativas (las mismas que
// las tarjetas de arriba). Arranca abierta; abierta/cerrada, la moneda y el
// rango se recuerdan por navegador.
const HISTORY_OPEN_KEY = 'bliss_finanzas_balance_history_open'
const HISTORY_CURRENCY_KEY = 'bliss_finanzas_balance_history_currency'
const HISTORY_WEEKS_KEY = 'bliss_finanzas_balance_history_weeks'
const HISTORY_RANGES = [{ weeks: 13, label: '3 meses' }, { weeks: 26, label: '6 meses' }, { weeks: 52, label: '1 año' }]

function readStored(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback } catch { return fallback }
}
function store(key, value) {
  try { localStorage.setItem(key, value) } catch { /* sin storage */ }
}

function Segmented({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5">
      {options.map(o => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)} aria-pressed={value === o.value}
          className={`px-2.5 py-1 text-xs rounded-md ${value === o.value ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900 font-medium' : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function BalanceHistoryCard({ refreshKey }) {
  const [open, setOpen] = useState(() => readStored(HISTORY_OPEN_KEY, '1') !== '0')
  const [weeks, setWeeks] = useState(() => {
    const stored = Number(readStored(HISTORY_WEEKS_KEY, 26))
    return HISTORY_RANGES.some(r => r.weeks === stored) ? stored : 26
  })
  const [currency, setCurrency] = useState(() => readStored(HISTORY_CURRENCY_KEY, 'ARS'))
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(false)
    api.get('/finanzas/balances/history', { params: { weeks } })
      .then(res => { if (!cancelled) setData(res.data) })
      .catch(() => { if (!cancelled) setError(true) })
    return () => { cancelled = true }
  }, [open, weeks, refreshKey])

  function toggle() {
    setOpen(v => { store(HISTORY_OPEN_KEY, v ? '0' : '1'); return !v })
  }
  function chooseCurrency(c) { setCurrency(c); store(HISTORY_CURRENCY_KEY, c) }
  function chooseWeeks(w) { setWeeks(w); store(HISTORY_WEEKS_KEY, String(w)) }

  const currencies = data?.currencies ?? []
  // Si la moneda recordada ya no tiene cuentas operativas, la primera (pesos va primero).
  const series = currencies.find(c => c.currency === currency) ?? currencies[0]

  return (
    <div className="mb-6 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl">
      <button type="button" onClick={toggle} aria-expanded={open}
        className="w-full flex items-center justify-between px-4 py-3 text-left">
        <span className="text-sm font-semibold text-gray-900 dark:text-white">
          Evolución semanal{series ? ` del total en ${currencyLabel(series.currency)}` : ''}
        </span>
        <span className="text-xs text-primary-600 dark:text-primary-400">{open ? 'Ocultar' : 'Ver'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            {currencies.length > 1 ? (
              <Segmented label="Moneda" value={series?.currency}
                options={currencies.map(c => ({ value: c.currency, label: c.currency === 'ARS' ? 'Pesos' : c.currency === 'USD' ? 'Dólares' : c.currency === 'BTC' ? 'Bitcoin' : c.currency }))}
                onChange={chooseCurrency} />
            ) : <span />}
            <Segmented label="Rango" value={weeks} options={HISTORY_RANGES.map(r => ({ value: r.weeks, label: r.label }))} onChange={chooseWeeks} />
          </div>
          {error ? <p className="text-sm text-red-500 py-4">No se pudo cargar la evolución.</p>
            : !data ? <p className="text-sm text-gray-400 text-center py-8">Cargando…</p>
            : !series ? <p className="text-sm text-gray-400 text-center py-8">Sin cuentas operativas.</p>
            : <BalanceHistoryChart series={series} />}
        </div>
      )}
    </div>
  )
}

export default function BalancesTab({ accounts: accountsCatalog, taxes }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [data, setData] = useState(null)
  const [pendingChecks, setPendingChecks] = useState([])
  const [detailAccountId, setDetailAccountId] = useState(null)
  const [creditingCheck, setCreditingCheck] = useState(null)
  // Sube con cada cambio (ajuste, valuación, cheque) para que el gráfico se recargue también.
  const [historyKey, setHistoryKey] = useState(0)

  const load = useCallback(async () => {
    const params = {}
    if (from) params.from = from
    if (to) params.to = to
    const [balRes, checksRes] = await Promise.all([
      api.get('/finanzas/balances', { params }),
      api.get('/finanzas/checks', { params: { status: 'pending' } }),
    ])
    setData(balRes.data)
    setPendingChecks(checksRes.data)
  }, [from, to])

  useEffect(() => { load() }, [load])

  function handleChanged() {
    load()
    setHistoryKey(k => k + 1)
  }

  if (!data) return <p className="text-center text-sm text-gray-400 py-10">Cargando…</p>

  // Se deriva de `data` (no se guarda el objeto) para que el panel vea el
  // disponible actualizado después de un ajuste o valuación.
  const detailAccount = data.accounts.find(a => a.id === detailAccountId) || null
  const operatingAccounts = data.accounts.filter(a => a.balanceGroup !== 'investment')
  const investmentAccounts = data.accounts.filter(a => a.balanceGroup === 'investment')
  // La tarjeta de disponible de una moneda sale solo si hay alguna cuenta
  // operativa en ella: una moneda que solo tiene cuentas de Inversión (ej. una
  // wallet BTC de largo plazo) mostraba un "Bitcoin $0" que no significa nada.
  const operatingCurrencies = new Set(operatingAccounts.map(a => a.currency))
  const ars = data.totalsByCurrency.ARS
  const showArs = ars && operatingCurrencies.has('ARS')
  const otherCurrencies = Object.keys(data.totalsByCurrency).filter(c => c !== 'ARS' && operatingCurrencies.has(c))
  // Inversión (cuentas a largo plazo) va aparte, una tarjeta por moneda que tenga alguna.
  const investmentCurrencies = Object.keys(data.totalsByCurrency).filter(c => data.totalsByCurrency[c].investmentAccounts > 0)

  return (
    <div>
      <div className="flex justify-end gap-2 mb-4">
        <input type="date" className={input} value={from} onChange={e => setFrom(e.target.value)} />
        <span className="self-center text-gray-400 text-sm">a</span>
        <input type="date" className={input} value={to} onChange={e => setTo(e.target.value)} />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        {showArs && (
          <>
            <SummaryCard dark label="Total en pesos" value={fmtMoney(ars.total, 'ARS')} sub="Disponible + fondos" />
            <SummaryCard label="Disponible en pesos" value={fmtMoney(ars.disponible, 'ARS')} />
            <SummaryCard label="En fondos" value={fmtMoney(ars.fondos, 'ARS')} />
          </>
        )}
        {otherCurrencies.map(cur => (
          <SummaryCard key={cur} label={cur === 'USD' ? 'Dólares' : cur === 'BTC' ? 'Bitcoin' : cur} value={fmtMoney(data.totalsByCurrency[cur].total, cur)} />
        ))}
        <SummaryCard highlight label="Cheques en cartera"
          value={fmtMoney(ars?.pendingChecks.amount ?? 0, 'ARS')}
          sub={`${ars?.pendingChecks.count ?? 0} cheque${(ars?.pendingChecks.count ?? 0) === 1 ? '' : 's'} · no disponible`} />
      </div>

      {/* La evolución va arriba, pegada a los totales que grafica. */}
      <BalanceHistoryCard refreshKey={historyKey} />

      {pendingChecks.length > 0 && (
        <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-4 mb-6">
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">Cheques pendientes</h3>
          <div className="space-y-1.5">
            {pendingChecks.map(c => (
              <button key={c.id} onClick={() => setCreditingCheck(c)}
                className="w-full flex items-center justify-between gap-2 text-left text-sm rounded-lg px-2 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-900/30">
                <span className="text-gray-900 dark:text-white">
                  N° {c.number} · {c.movement.item?.name}
                  {checkInvoiceLabel(c, c.movement) && <span className="text-xs text-gray-400"> · Factura {checkInvoiceLabel(c, c.movement)}</span>}
                  {checkGroupLabel(c) && <span className="text-xs text-orange-600 dark:text-orange-400"> · {checkGroupLabel(c)}</span>}
                </span>
                <span className="text-xs text-gray-400">Cobro est. {fmtDate(c.estimatedCollectionDate)}</span>
                <span className="font-medium text-gray-900 dark:text-white">{fmtMoney(c.movement.amount, c.movement.account?.currency)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {investmentAccounts.length > 0 && (
        <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">Cuentas operativas</h3>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {operatingAccounts.map(account => (
          <AccountBalanceCard key={account.id} account={account} onClick={() => setDetailAccountId(account.id)} />
        ))}
      </div>

      {/* Inversión va al final, separada, con sus propios totales: a propósito
          no queda a la vista junto al disponible — es plata de largo plazo y
          verla arriba la hacía parecer disponible. */}
      {investmentAccounts.length > 0 && (
        <section aria-label="Inversión" className="mt-10 pt-6 border-t border-gray-200 dark:border-gray-700">
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">Inversión</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
            {investmentCurrencies.map(cur => (
              <SummaryCard key={`inv-${cur}`} label={`Inversión en ${cur === 'ARS' ? 'pesos' : cur}`} value={fmtMoney(data.totalsByCurrency[cur].inversion, cur)} sub="Largo plazo" />
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {investmentAccounts.map(account => (
              <AccountBalanceCard key={account.id} account={account} onClick={() => setDetailAccountId(account.id)} />
            ))}
          </div>
        </section>
      )}

      {detailAccount && (
        <AccountDetailPanel account={detailAccount} accounts={accountsCatalog} taxes={taxes} onClose={() => setDetailAccountId(null)} onChanged={handleChanged} />
      )}
      {creditingCheck && (
        <CreditCheckModal check={creditingCheck} accounts={accountsCatalog} taxes={taxes}
          onClose={() => setCreditingCheck(null)}
          onSaved={() => { setCreditingCheck(null); handleChanged() }} />
      )}
    </div>
  )
}
