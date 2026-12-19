import { useEffect, useState, useCallback } from 'react'
import api from '../../api/client'
import { fmtMoney } from '../../utils/format'
import { customerStatusMeta, STATUS_BADGE } from './financeCatalog'
import CustomerDetail from './CustomerDetail'
import NewCustomerModal from './NewCustomerModal'
import NewInvoiceModal from './NewInvoiceModal'
import AgingBar from './charts/AgingBar'

const input = 'border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

// Pestaña Clientes (sección 4.4): tarjetas Total a cobrar/Vencido, buscador
// (nombre o razón social) + "Solo con saldo" + orden (A-Z por defecto, o por
// saldo: vencidos primero — lo ordena el backend). Clic en una fila → CustomerDetail.
const SORT_KEY = 'bliss_finanzas_customers_sort'
function readSort() {
  try { return localStorage.getItem(SORT_KEY) === 'balance' ? 'balance' : 'name' } catch { return 'name' }
}
const CURRENCY_ORDER = ['ARS', 'USD', 'BTC'] // mismo orden que el backend

// Una línea por moneda (los clientes con todo en pesos ven una sola, como antes).
function PerCurrency({ balances, field }) {
  return (balances || []).map(b => <span key={b.currency} className="block whitespace-nowrap">{fmtMoney(b[field], b.currency)}</span>)
}

// Total a cobrar y vencido, por moneda (mismo criterio que antes, que sumaba
// todos los saldos: uno a favor resta). Siempre devuelve al menos ARS.
export function totalsByCurrency(customers) {
  const map = new Map()
  for (const c of customers) {
    for (const b of c.balances || []) {
      if (!map.has(b.currency)) map.set(b.currency, { currency: b.currency, toCollect: 0, overdue: 0 })
      const t = map.get(b.currency)
      t.toCollect += Number(b.saldo)
      if (b.status === 'overdue') t.overdue += Number(b.saldo)
    }
  }
  if (map.size === 0) map.set('ARS', { currency: 'ARS', toCollect: 0, overdue: 0 })
  const order = c => { const i = CURRENCY_ORDER.indexOf(c); return i < 0 ? 99 : i }
  return [...map.values()].sort((a, b) => order(a.currency) - order(b.currency) || a.currency.localeCompare(b.currency))
}

export default function CustomersTab({ accounts, categories, items, taxes, issuers, financeIvaMode, refreshKey, onDataChange }) {
  const [search, setSearch] = useState('')
  const [onlyWithBalance, setOnlyWithBalance] = useState(false)
  const [sort, setSort] = useState(readSort)
  const [customers, setCustomers] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [showNew, setShowNew] = useState(false)
  // Facturar sin entrar al cliente: el botón de la fila abre el mismo modal
  // del detalle, ya con ese cliente elegido.
  const [invoiceFor, setInvoiceFor] = useState(null)
  // Antigüedad de saldos (GET /customers/aging): un tramo elegido filtra la lista.
  const [aging, setAging] = useState(null)
  const [agingCurrency, setAgingCurrency] = useState(null)
  const [agingBucket, setAgingBucket] = useState(null)

  const load = useCallback(async () => {
    const params = {}
    if (search.trim()) params.search = search.trim()
    if (onlyWithBalance) params.onlyWithBalance = 'true'
    params.sort = sort
    const res = await api.get('/finanzas/customers', { params })
    setCustomers(res.data)
  }, [search, onlyWithBalance, sort])

  function changeSort(value) {
    setSort(value)
    try { localStorage.setItem(SORT_KEY, value) } catch { /* sin storage: queda en memoria */ }
  }

  useEffect(() => { load() }, [load, refreshKey])

  const loadAging = useCallback(async () => {
    try {
      const res = await api.get('/finanzas/customers/aging')
      setAging(res.data)
    } catch { setAging(null) }
  }, [])
  useEffect(() => { loadAging() }, [loadAging, refreshKey])

  if (openId) {
    return (
      // `key`: lo que se carga o se factura desde el encabezado de la página
      // también cambia este cliente — remontar es la forma más simple de que
      // el detalle no quede mostrando el saldo viejo.
      <CustomerDetail key={refreshKey} itemId={openId} accounts={accounts} categoriesList={categories} items={items} taxes={taxes} issuers={issuers} financeIvaMode={financeIvaMode}
        onDataChange={onDataChange}
        onBack={() => { setOpenId(null); load(); loadAging(); onDataChange?.() }} />
    )
  }

  const agingData = aging?.currencies.find(c => c.currency === agingCurrency) || aging?.currencies[0] || null
  const bucket = agingData && agingBucket ? agingData.buckets.find(b => b.key === agingBucket) : null
  const bucketIds = bucket ? new Set(bucket.customers.map(c => c.id)) : null
  const visibleCustomers = bucketIds ? (customers || []).filter(c => bucketIds.has(c.id)) : (customers || [])

  // Totales por moneda: un saldo en dólares no se suma a uno en pesos.
  const totals = totalsByCurrency(customers || [])

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 mb-5 max-w-md">
        <div className="bg-gray-900 dark:bg-black text-white rounded-2xl p-4">
          <p className="text-xs text-gray-300">Total a cobrar</p>
          {totals.map(t => <p key={t.currency} className="text-xl font-bold">{fmtMoney(t.toCollect, t.currency)}</p>)}
        </div>
        <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-4">
          <p className="text-xs text-gray-400">Vencido</p>
          {totals.map(t => <p key={t.currency} className="text-xl font-bold text-red-600 dark:text-red-400">{fmtMoney(t.overdue, t.currency)}</p>)}
        </div>
      </div>

      {agingData && (
        <>
          {aging.currencies.length > 1 && (
            <div className="flex justify-end mb-2">
              <select className={`${input} py-1`} aria-label="Moneda de la antigüedad" value={agingData.currency}
                onChange={e => { setAgingCurrency(e.target.value); setAgingBucket(null) }}>
                {aging.currencies.map(c => <option key={c.currency} value={c.currency}>{c.currency}</option>)}
              </select>
            </div>
          )}
          <AgingBar data={agingData} selected={agingBucket} onSelect={setAgingBucket} />
        </>
      )}

      <div className="flex flex-wrap items-center gap-3 mb-4">
        {bucket && (
          <span className="inline-flex items-center gap-1.5 text-xs bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-300 rounded-full pl-3 pr-1 py-1">
            Deben: {bucket.label}
            <button type="button" onClick={() => setAgingBucket(null)} aria-label="Quitar filtro de antigüedad" className="rounded-full w-5 h-5 hover:bg-primary-100 dark:hover:bg-primary-900/40">✕</button>
          </span>
        )}
        <input className={`${input} flex-1 max-w-xs`} placeholder="Buscar cliente…" value={search} onChange={e => setSearch(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
          <input type="checkbox" checked={onlyWithBalance} onChange={e => setOnlyWithBalance(e.target.checked)} /> Solo con saldo
        </label>
        <select className={`${input} py-1.5`} value={sort} onChange={e => changeSort(e.target.value)} aria-label="Ordenar clientes">
          <option value="name">Ordenar: A-Z</option>
          <option value="balance">Ordenar: por saldo</option>
        </select>
        <div className="flex-1" />
        <button onClick={() => setShowNew(true)} className="bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-xl px-4 py-2 text-sm">+ Nuevo cliente</button>
      </div>

      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400 border-b border-gray-100 dark:border-gray-700">
              <th className="px-4 py-2 font-medium">Cliente</th>
              <th className="px-4 py-2 font-medium text-right">Facturado</th>
              <th className="px-4 py-2 font-medium text-right">Cobrado</th>
              <th className="px-4 py-2 font-medium text-right">Saldo</th>
              <th className="px-4 py-2 font-medium">Estado</th>
              <th className="px-4 py-2 font-medium">Última factura</th>
              <th className="px-4 py-2"><span className="sr-only">Acciones</span></th>
            </tr>
          </thead>
          <tbody>
            {visibleCustomers.map(c => {
              const meta = customerStatusMeta(c.status)
              return (
                <tr key={c.id} onClick={() => setOpenId(c.id)} className="border-b border-gray-50 dark:border-gray-700/50 hover:bg-gray-50 dark:hover:bg-gray-900/30 cursor-pointer">
                  <td className="px-4 py-2.5 text-gray-900 dark:text-white font-medium">
                    {c.name}
                    {c.legalName && c.legalName !== c.name && <p className="text-xs text-gray-400 font-normal">{c.legalName}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-500 dark:text-gray-400"><PerCurrency balances={c.balances} field="facturado" /></td>
                  <td className="px-4 py-2.5 text-right text-gray-500 dark:text-gray-400"><PerCurrency balances={c.balances} field="cobrado" /></td>
                  <td className="px-4 py-2.5 text-right font-medium text-gray-900 dark:text-white"><PerCurrency balances={c.balances} field="saldo" /></td>
                  <td className="px-4 py-2.5"><span className={`text-[11px] rounded-full px-2 py-0.5 ${STATUS_BADGE[meta.color]}`}>{meta.label}</span></td>
                  <td className="px-4 py-2.5 text-gray-500 dark:text-gray-400">{c.lastInvoice ? `${c.lastInvoice.number} · ${fmtDate(c.lastInvoice.issueDate)}` : '—'}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button type="button" onClick={e => { e.stopPropagation(); setInvoiceFor(c) }}
                      className="border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap">
                      Facturar
                    </button>
                  </td>
                </tr>
              )
            })}
            {customers !== null && customers.length === 0 && (
              <tr><td colSpan={7} className="text-center text-sm text-gray-400 py-8">Sin clientes todavía — creá el primero con "+ Nuevo cliente".</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {showNew && (
        <NewCustomerModal categories={categories} issuers={issuers}
          onClose={() => setShowNew(false)}
          onCreated={(created) => { setShowNew(false); load(); onDataChange?.(); setOpenId(created.id) }}
        />
      )}

      {invoiceFor && (
        <NewInvoiceModal items={items} issuers={issuers} defaultItemId={invoiceFor.id} financeIvaMode={financeIvaMode}
          onClose={() => setInvoiceFor(null)}
          onSaved={() => { setInvoiceFor(null); load(); onDataChange?.() }}
        />
      )}
    </div>
  )
}
