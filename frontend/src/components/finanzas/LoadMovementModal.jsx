import { useState, useEffect } from 'react'
import api from '../../api/client'
import { fmtMoney } from '../../utils/format'
import { ACCOUNT_APPLICATIONS, TRANSFER_REASONS, isFundTransferReason, isCollectableInvoice, invoiceHeadroom } from './financeCatalog'
import ItemPicker from './ItemPicker'
import TaxesBlock from './TaxesBlock'
import CardStatementImport from './CardStatementImport'
import WithholdingField, { useWithholding, suggestWithholding } from './WithholdingField'
import InvoiceConversionField, { useInvoiceConversion } from './InvoiceConversionField'
import { X } from 'lucide-react'
import Icon from '../ui/Icon'
import useWorkspaceToday from '../../hooks/useWorkspaceToday'

const input = 'w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'
const label = 'block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1'

const MODES = [
  { id: 'income',   label: 'Ingreso' },
  { id: 'expense',  label: 'Egreso' },
  { id: 'transfer', label: 'Entre cuentas' },
  { id: 'card',     label: 'Tarjeta' },
]

// `prefill` (opcional) fija el item y arranca en Ingreso: { item, invoiceId? }
// para cobrar una factura, o { item, amount, extraPaymentId } para "Registrar
// cobro" de una cuota de un Extra (queda aplicado "A cuenta" + vinculado a la cuota).
// `transferPrefill` (opcional) arranca en "Entre cuentas" con { reason, accountId }.
export default function LoadMovementModal({ accounts, categories, items, taxes, defaultMode = 'income', prefill, transferPrefill, title, onClose, onSaved }) {
  const [mode, setMode] = useState(prefill ? 'income' : transferPrefill ? 'transfer' : defaultMode)

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className={`relative bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full ${mode === 'card' ? 'max-w-4xl' : 'max-w-lg'} p-6 max-h-[90vh] overflow-y-auto`} onClick={e => e.stopPropagation()}>
        <button onClick={onClose} aria-label="Cerrar" className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">✕</button>
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4 pr-8">{title || 'Nuevo movimiento'}</h2>

        {!prefill && !transferPrefill && (
          <div className="flex gap-1 bg-gray-100 dark:bg-gray-900 rounded-xl p-1 mb-5 w-fit">
            {MODES.map(m => (
              <button key={m.id} type="button" onClick={() => setMode(m.id)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${mode === m.id ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-500 dark:text-gray-400'}`}>
                {m.label}
              </button>
            ))}
          </div>
        )}

        {mode === 'card' ? (
          <CardStatementImport accounts={accounts} categories={categories} items={items} onClose={onClose} onSaved={onSaved} />
        ) : mode === 'transfer' ? (
          <TransferForm accounts={accounts} taxes={taxes} prefill={transferPrefill} onClose={onClose} onSaved={onSaved} />
        ) : (
          <MovementForm type={mode} accounts={accounts} categories={categories} items={items} taxes={taxes} prefill={prefill} onClose={onClose} onSaved={onSaved} />
        )}
      </div>
    </div>
  )
}

function MovementForm({ type, accounts, categories, items, taxes, prefill, onClose, onSaved }) {
  const isIncome = type === 'income'
  const [item, setItem] = useState(prefill?.item || null)
  const [categoryId, setCategoryId] = useState(prefill?.item ? String(prefill.item.categoryId) : '')
  const [accountId, setAccountId] = useState('')
  const today = useWorkspaceToday() // "hoy" en la zona del workspace, no en UTC
  const [date, setDate] = useState(today)
  const [amount, setAmount] = useState(prefill?.amount != null ? String(prefill.amount) : '')
  const [note, setNote] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('transfer')
  // Un pago puede llegar en varios cheques: con uno solo, su monto es el
  // "Monto" general; con más, cada cheque lleva el suyo y el general es la suma.
  const [checks, setChecks] = useState([{ number: '', date: '', amount: '' }])
  const [checkInvoiceNumber, setCheckInvoiceNumber] = useState('')
  const [accountApplication, setAccountApplication] = useState(prefill?.invoiceId ? 'invoice' : 'on_account')
  const [invoiceId, setInvoiceId] = useState(prefill?.invoiceId ? String(prefill.invoiceId) : '')
  const [pendingInvoices, setPendingInvoices] = useState([])
  const [pendingExtraPayments, setPendingExtraPayments] = useState([])
  const [extraPaymentId, setExtraPaymentId] = useState(prefill?.extraPaymentId ? String(prefill.extraPaymentId) : '')
  const [taxIds, setTaxIds] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const typeCategories = categories.filter(c => c.type === type && c.active)
  const account = accounts.find(a => a.id === Number(accountId)) || null
  const isCheck = isIncome && paymentMethod === 'check'
  const multiCheck = isCheck && checks.length > 1
  const checksTotal = checks.reduce((sum, c) => sum + (Number(c.amount) || 0), 0)
  // Lo que se cobra en total: con varios cheques, la suma de sus montos.
  const totalAmount = multiCheck ? (checksTotal > 0 ? String(checksTotal) : '') : amount
  // Con cheque de un cliente, la aplicación a cuenta se elige dentro del bloque
  // del cheque ("Factura asociada"), no en el selector general.
  const checkForCustomer = isCheck && !!item?.tracksAccount
  // Retenciones: solo en un cobro que cancela deuda del cliente (factura o a
  // cuenta). Con una factura elegida, se sugiere lo que falta para saldarla.
  const canWithhold = isIncome && !!item?.tracksAccount && (accountApplication === 'invoice' || accountApplication === 'on_account')
  const selectedInvoice = accountApplication === 'invoice' ? pendingInvoices.find(i => String(i.id) === invoiceId) || null : null
  const headroom = selectedInvoice ? invoiceHeadroom(selectedInvoice) : null
  // Factura en otra moneda que la cuenta (ej. USD cobrada en pesos): se pide la
  // cotización y se manda cuánto cancela, en la moneda de la factura.
  const invoiceCurrency = selectedInvoice ? (selectedInvoice.currency || 'ARS') : null
  const crossCurrency = !!(account && invoiceCurrency && account.currency !== invoiceCurrency)
  // Con monedas distintas, "pendiente − recibido" no tiene sentido: sin sugerencia.
  const withholding = useWithholding({ suggested: crossCurrency ? null : suggestWithholding(headroom, totalAmount) })
  const sendsWithholding = canWithhold && withholding.amount > 0
  const conversion = useInvoiceConversion({
    accountCurrency: account?.currency, invoiceCurrency,
    total: (Number(totalAmount) || 0) + (sendsWithholding ? withholding.amount : 0),
  })

  // Pasar de Ingreso a Egreso (o al revés) deja el form montado: el item y la
  // categoría elegidos son del otro tipo. El resto de lo cargado se conserva.
  useEffect(() => {
    if (prefill) return
    setItem(null)
    setCategoryId('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type])

  useEffect(() => {
    if (!isIncome || !item?.tracksAccount || (accountApplication !== 'invoice' && !isCheck)) { setPendingInvoices([]); return }
    let cancelled = false
    api.get('/finanzas/invoices', { params: { itemId: item.id } }).then(res => {
      if (cancelled) return
      const pending = res.data
        .filter(i => isCollectableInvoice(i) && invoiceHeadroom(i) > 0)
        .sort((a, b) => new Date(a.issueDate) - new Date(b.issueDate))
      setPendingInvoices(pending)
      if (!invoiceId && pending.length && accountApplication === 'invoice') {
        const first = prefill?.invoiceId && pending.some(p => p.id === prefill.invoiceId) ? prefill.invoiceId : pending[0].id
        setInvoiceId(String(first))
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, accountApplication, isCheck])

  // "A cuenta" con un item que tiene extras con pagos pendientes — ofrecer
  // vincular el cobro a uno puntual (opcional), mismo mecanismo que ya existe
  // para facturas (ver movements.controller.js `extraPaymentId`).
  useEffect(() => {
    if (!isIncome || !item?.tracksAccount || accountApplication !== 'on_account') { setPendingExtraPayments([]); setExtraPaymentId(''); return }
    let cancelled = false
    api.get('/finanzas/extras', { params: { itemId: item.id, payments: 'pending' } }).then(res => {
      if (cancelled) return
      const flat = res.data.flatMap(ex => ex.payments
        .filter(p => !p.movementId)
        .map(p => ({ id: p.id, label: `${ex.action} · pago ${p.number} de ${ex.payments.length} · ${fmtMoney(p.amount, 'ARS')}` })))
      setPendingExtraPayments(flat)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, accountApplication])

  useEffect(() => {
    if (prefill?.invoiceId && invoiceId === String(prefill.invoiceId) && !amount) {
      const inv = pendingInvoices.find(i => i.id === prefill.invoiceId)
      if (inv) setAmount(String(Number(inv.amount) - Number(inv.collected)))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingInvoices])

  function updateCheck(index, patch) {
    setChecks(prev => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)))
  }

  // Al pasar de uno a dos cheques, el monto ya cargado queda como el del primero.
  function addCheck() {
    setChecks(prev => {
      const base = prev.length === 1 ? [{ ...prev[0], amount: prev[0].amount || amount }] : prev
      return [...base, { number: '', date: '', amount: '' }]
    })
  }

  // Al volver a un solo cheque, su monto pasa a ser el "Monto" general.
  function removeCheck(index) {
    const next = checks.filter((_, i) => i !== index)
    if (next.length === 1) setAmount(next[0].amount || '')
    setChecks(next)
  }

  function handleItemChange(it) {
    setItem(it)
    if (it && !categoryId) setCategoryId(String(it.categoryId))
  }

  async function handleSave() {
    if (!item) { setError('Elegí un item'); return }
    if (!categoryId) { setError('Elegí una categoría'); return }
    if (!accountId) { setError(`Elegí ${isIncome ? 'a qué cuenta entra' : 'de qué cuenta sale'}`); return }
    if (multiCheck) {
      const bad = checks.findIndex(c => !c.number.trim() || !c.date || !(Number(c.amount) > 0))
      if (bad >= 0) { setError(`Faltan datos del cheque ${bad + 1} (número, fecha de cobro y monto)`); return }
    } else {
      if (!amount || Number(amount) <= 0) { setError('Monto inválido'); return }
      if (isCheck && (!checks[0].number.trim() || !checks[0].date)) { setError('Faltan datos del cheque (número y fecha de cobro)'); return }
    }
    if (isIncome && item.tracksAccount && accountApplication === 'invoice' && !invoiceId) { setError('Elegí a qué factura se aplica'); return }
    if (canWithhold && withholding.checked && Number(withholding.value) < 0) { setError('Monto de retenciones inválido'); return }
    if (conversion.needed && !(conversion.applied > 0)) { setError(`Cargá la cotización: la factura es en ${conversion.invoiceCurrency}`); return }

    setSaving(true); setError('')
    try {
      const body = {
        type, date, itemId: item.id, categoryId: Number(categoryId), accountId: Number(accountId),
        amount: Number(totalAmount), note: note.trim() || undefined,
      }
      if (isIncome) {
        body.paymentMethod = paymentMethod
        if (item.tracksAccount) {
          body.accountApplication = accountApplication
          if (accountApplication === 'invoice') body.invoiceId = Number(invoiceId)
          if (accountApplication === 'invoice' && conversion.needed) body.invoiceAppliedAmount = conversion.applied
          if (accountApplication === 'on_account' && extraPaymentId) body.extraPaymentId = Number(extraPaymentId)
          if (sendsWithholding) body.withholdingAmount = withholding.amount
        }
        if (isCheck) {
          const invoiceNumber = !item.tracksAccount ? (checkInvoiceNumber.trim() || undefined) : undefined
          if (multiCheck) {
            body.checks = checks.map(c => ({ number: c.number.trim(), estimatedCollectionDate: c.date, amount: Number(c.amount), invoiceNumber }))
          } else {
            body.check = { number: checks[0].number.trim(), estimatedCollectionDate: checks[0].date, invoiceNumber }
          }
        } else body.taxIds = [...taxIds]
      } else {
        body.taxIds = [...taxIds]
      }
      await api.post('/finanzas/movements', body)
      onSaved()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally { setSaving(false) }
  }

  return (
    <div className="space-y-4">
      <div>
        <label className={label}>Item</label>
        {prefill?.item ? (
          <p className="text-sm text-gray-900 dark:text-white bg-gray-50 dark:bg-gray-900/40 rounded-lg px-3 py-2">{prefill.item.name}</p>
        ) : (
          <ItemPicker type={type} items={items} categories={categories} value={item?.id} onChange={handleItemChange} />
        )}
      </div>

      <div>
        <label className={label}>Categoría</label>
        <select className={input} value={categoryId} onChange={e => setCategoryId(e.target.value)}>
          <option value="">Elegir…</option>
          {typeCategories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label}>{isIncome ? 'Entra a' : 'Desde'}</label>
          <select className={input} value={accountId} onChange={e => setAccountId(e.target.value)}>
            <option value="">Elegir cuenta…</option>
            {accounts.filter(a => a.active).map(a => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
          </select>
        </div>
        <div>
          <label className={label}>{isIncome ? 'Fecha de recepción' : 'Fecha'}</label>
          <input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} />
        </div>
      </div>

      <div>
        <label className={label}>{canWithhold && withholding.checked ? 'Monto recibido' : 'Monto'}</label>
        {multiCheck ? (
          <>
            <p className="text-sm font-medium text-gray-900 dark:text-white bg-gray-50 dark:bg-gray-900/40 rounded-lg px-3 py-2">{fmtMoney(checksTotal, account?.currency || 'ARS')}</p>
            <p className="text-xs text-gray-400 mt-1">Suma de los {checks.length} cheques.</p>
          </>
        ) : (
          <input type="number" step="any" className={input} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" />
        )}
      </div>

      {canWithhold && <WithholdingField withholding={withholding} amount={totalAmount} headroom={crossCurrency ? null : headroom} currency={account?.currency || 'ARS'} />}

      <InvoiceConversionField conversion={conversion} headroom={headroom} />

      {isIncome && (
        <div>
          <label className={label}>Forma de cobro</label>
          <div className="flex gap-1 bg-gray-100 dark:bg-gray-900 rounded-xl p-1 w-fit">
            {[{ k: 'transfer', l: 'Transferencia' }, { k: 'check', l: 'Cheque' }].map(o => (
              <button key={o.k} type="button" onClick={() => setPaymentMethod(o.k)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${paymentMethod === o.k ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-500 dark:text-gray-400'}`}>
                {o.l}
              </button>
            ))}
          </div>
        </div>
      )}

      {isCheck && (
        <div className="bg-orange-50 dark:bg-orange-900/10 border border-orange-200 dark:border-orange-900/30 rounded-xl p-3 space-y-2">
          {checks.map((c, i) => (
            <div key={i}>
              {multiCheck && (
                <div className="flex items-center justify-between mb-1">
                  <p className="text-xs font-semibold text-orange-700 dark:text-orange-400">Cheque {i + 1}</p>
                  <button type="button" onClick={() => removeCheck(i)} aria-label={`Quitar cheque ${i + 1}`}
                    className="text-gray-400 hover:text-red-500">
                    <Icon as={X} size={14} />
                  </button>
                </div>
              )}
              <div className={`grid gap-2 ${multiCheck ? 'grid-cols-3' : 'grid-cols-2'}`}>
                <div>
                  <label className={label}>N° de cheque</label>
                  <input className={input} value={c.number} onChange={e => updateCheck(i, { number: e.target.value })} />
                </div>
                <div>
                  <label className={label}>Fecha de cobro</label>
                  <input type="date" className={input} value={c.date} onChange={e => updateCheck(i, { date: e.target.value })} />
                </div>
                {multiCheck && (
                  <div>
                    <label className={label}>Monto</label>
                    <input type="number" step="any" className={input} value={c.amount} onChange={e => updateCheck(i, { amount: e.target.value })} placeholder="0" />
                  </div>
                )}
              </div>
            </div>
          ))}
          <button type="button" onClick={addCheck}
            className="text-sm font-medium text-orange-700 dark:text-orange-400 hover:underline">
            + Agregar otro cheque
          </button>
          <div>
            <label className={label}>Factura asociada</label>
            {checkForCustomer ? (
              <select className={input}
                value={accountApplication === 'invoice' ? `inv:${invoiceId}` : accountApplication}
                onChange={e => {
                  const v = e.target.value
                  if (v.startsWith('inv:')) { setAccountApplication('invoice'); setInvoiceId(v.slice(4)) }
                  else { setAccountApplication(v); setInvoiceId('') }
                }}>
                {pendingInvoices.map(inv => (
                  <option key={inv.id} value={`inv:${inv.id}`}>{inv.number || 'Sin número'} · pendiente {fmtMoney(invoiceHeadroom(inv), inv.currency || 'ARS')}</option>
                ))}
                <option value="on_account">Sin factura — queda a cuenta del cliente</option>
                <option value="no_effect">No afecta la cuenta del cliente</option>
              </select>
            ) : (
              <input className={input} placeholder="N° de factura (opcional)" value={checkInvoiceNumber} onChange={e => setCheckInvoiceNumber(e.target.value)} />
            )}
            {checkForCustomer && accountApplication === 'on_account' && pendingExtraPayments.length > 0 && (
              <select className={`${input} mt-2`} value={extraPaymentId} onChange={e => setExtraPaymentId(e.target.value)}>
                <option value="">¿Corresponde a un pago de un extra? (opcional)</option>
                {pendingExtraPayments.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            )}
          </div>
          <p className="text-xs text-orange-700 dark:text-orange-400">
            {multiCheck
              ? 'Quedan como cheques pendientes del mismo pago. Cada uno suma al banco recién cuando lo marqués como acreditado, por separado, y ahí confirmás su fecha real y sus impuestos.'
              : 'Queda como cheque pendiente. Suma al banco recién cuando lo marqués como acreditado, y ahí confirmás la fecha real y los impuestos.'}
          </p>
        </div>
      )}

      {!isCheck && account && <TaxesBlock account={account} allTaxes={taxes} baseAmount={amount} selectedTaxIds={taxIds} onChange={setTaxIds} />}

      {isIncome && item?.tracksAccount && !checkForCustomer && (
        <div>
          <label className={label}>Aplicar a cuenta</label>
          <select className={input} value={accountApplication} onChange={e => { setAccountApplication(e.target.value); setInvoiceId('') }}>
            {ACCOUNT_APPLICATIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          {accountApplication === 'invoice' && (
            pendingInvoices.length > 0 ? (
              <select className={`${input} mt-2`} value={invoiceId} onChange={e => setInvoiceId(e.target.value)}>
                {pendingInvoices.map(inv => (
                  <option key={inv.id} value={inv.id}>{inv.number || 'Sin número'} · pendiente {fmtMoney(invoiceHeadroom(inv), inv.currency || 'ARS')}</option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-gray-400 mt-1">Este cliente no tiene facturas pendientes.</p>
            )
          )}
          {accountApplication === 'on_account' && pendingExtraPayments.length > 0 && (
            <select className={`${input} mt-2`} value={extraPaymentId} onChange={e => setExtraPaymentId(e.target.value)}>
              <option value="">¿Corresponde a un pago de un extra? (opcional)</option>
              {pendingExtraPayments.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          )}
        </div>
      )}

      <div>
        <label className={label}>Nota (opcional)</label>
        <input className={input} value={note} onChange={e => setNote(e.target.value)} />
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}

      <div className="flex gap-3 pt-2">
        <button type="button" onClick={onClose} className="flex-1 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-lg px-4 py-2 text-sm font-medium">Cancelar</button>
        <button type="button" onClick={handleSave} disabled={saving} className="flex-1 bg-primary-600 hover:bg-primary-700 text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50">Guardar</button>
      </div>
    </div>
  )
}

function TransferForm({ accounts, taxes, prefill, onClose, onSaved }) {
  const [reason, setReason] = useState(prefill?.reason || TRANSFER_REASONS[0].key)
  const [fromAccountId, setFromAccountId] = useState(prefill?.accountId ? String(prefill.accountId) : '')
  const [fromAmount, setFromAmount] = useState('')
  const [toAccountId, setToAccountId] = useState('')
  const [toAmount, setToAmount] = useState('')
  const today = useWorkspaceToday() // "hoy" en la zona del workspace, no en UTC
  const [date, setDate] = useState(today)
  const [note, setNote] = useState('')
  const [taxIds, setTaxIds] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const fromAccount = accounts.find(a => a.id === Number(fromAccountId)) || null
  const toAccount = accounts.find(a => a.id === Number(toAccountId)) || null
  const differentCurrency = fromAccount && toAccount && fromAccount.currency !== toAccount.currency
  const exchangeRate = differentCurrency && Number(fromAmount) > 0 && Number(toAmount) > 0
    ? Number(fromAmount) / Number(toAmount) : null
  // Aporte y rescate son dentro de una sola cuenta: un solo selector y un solo monto.
  const isFundMove = isFundTransferReason(reason)
  const fundAccounts = accounts.filter(a => a.active && a.hasInvestments)

  function handleReasonChange(next) {
    setReason(next)
    setError('')
    if (isFundTransferReason(next) && !fromAccount?.hasInvestments) setFromAccountId('')
  }

  async function handleSave() {
    const destAccountId = isFundMove ? fromAccountId : toAccountId
    const destAmount = isFundMove ? fromAmount : toAmount
    if (isFundMove && !fromAccountId) { setError('Elegí la cuenta'); return }
    if (!fromAccountId || !destAccountId) { setError('Elegí las dos cuentas'); return }
    if (!isFundMove && fromAccountId === toAccountId) { setError('Elegí dos cuentas distintas. Si es dentro de la misma cuenta, usá Aporte o Rescate de fondo'); return }
    if (!fromAmount || !destAmount || Number(fromAmount) <= 0 || Number(destAmount) <= 0) { setError(isFundMove ? 'Monto inválido' : 'Montos inválidos'); return }

    setSaving(true); setError('')
    try {
      await api.post('/finanzas/transfers', {
        date, reason, fromAccountId: Number(fromAccountId), fromAmount: Number(fromAmount),
        toAccountId: Number(destAccountId), toAmount: Number(destAmount),
        note: note.trim() || undefined, taxIds: [...taxIds],
      })
      onSaved()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally { setSaving(false) }
  }

  return (
    <div className="space-y-4">
      <div>
        <label className={label}>Qué es</label>
        <select className={input} value={reason} onChange={e => handleReasonChange(e.target.value)}>
          {TRANSFER_REASONS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
      </div>

      {isFundMove ? (
        <div className="border border-gray-200 dark:border-gray-700 rounded-xl p-3 space-y-2">
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-400 uppercase">Cuenta</p>
          {fundAccounts.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              <select className={input} value={fromAccountId} onChange={e => setFromAccountId(e.target.value)}>
                <option value="">Cuenta…</option>
                {fundAccounts.map(a => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
              </select>
              <input type="number" step="any" className={input} placeholder="Monto" value={fromAmount} onChange={e => setFromAmount(e.target.value)} />
            </div>
          ) : (
            <p className="text-sm text-gray-500 dark:text-gray-400">Ninguna cuenta tiene fondos. Activá "Tiene fondos" en la cuenta, desde Configuración.</p>
          )}
        </div>
      ) : (
        <>
          <div className="border border-red-200 dark:border-red-900/30 rounded-xl p-3 space-y-2">
            <p className="text-xs font-semibold text-red-600 dark:text-red-400 uppercase">Sale de</p>
            <div className="grid grid-cols-2 gap-2">
              <select className={input} value={fromAccountId} onChange={e => setFromAccountId(e.target.value)}>
                <option value="">Cuenta…</option>
                {accounts.filter(a => a.active).map(a => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
              </select>
              <input type="number" step="any" className={input} placeholder="Monto" value={fromAmount} onChange={e => setFromAmount(e.target.value)} />
            </div>
          </div>

          <div className="text-center text-gray-300 dark:text-gray-600">↓</div>

          <div className="border border-green-200 dark:border-green-900/30 rounded-xl p-3 space-y-2">
            <p className="text-xs font-semibold text-green-600 dark:text-green-400 uppercase">Entra a</p>
            <div className="grid grid-cols-2 gap-2">
              <select className={input} value={toAccountId} onChange={e => setToAccountId(e.target.value)}>
                <option value="">Cuenta…</option>
                {accounts.filter(a => a.active).map(a => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
              </select>
              <input type="number" step="any" className={input} placeholder="Monto" value={toAmount} onChange={e => setToAmount(e.target.value)} />
            </div>
            {exchangeRate != null && (
              <p className="text-xs text-gray-500 dark:text-gray-400">Tipo de cambio (calculado): {fmtMoney(exchangeRate, fromAccount.currency)}</p>
            )}
          </div>
        </>
      )}

      {fromAccount && <TaxesBlock account={fromAccount} allTaxes={taxes} baseAmount={fromAmount} selectedTaxIds={taxIds} onChange={setTaxIds} />}
      {!isFundMove && taxIds.size > 0 && <p className="text-xs text-gray-400 -mt-2">Se cobran sobre la cuenta de la que sale la plata.</p>}

      <p className="text-xs text-gray-400 bg-gray-50 dark:bg-gray-900/40 rounded-lg p-2">
        No suma como ingreso ni como egreso.{' '}
        {reason === 'fund_contribution' && 'Baja el disponible de la cuenta y sube sus fondos.'}
        {reason === 'fund_redemption' && 'Baja los fondos de la cuenta y sube su disponible.'}
        {!isFundMove && 'Baja el disponible de la cuenta de origen y aparece en la de destino.'}
        {' '}Los impuestos sí se registran como egreso.
      </p>

      <div>
        <label className={label}>Fecha</label>
        <input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} />
      </div>

      <div>
        <label className={label}>Nota (opcional)</label>
        <input className={input} value={note} onChange={e => setNote(e.target.value)} />
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}

      <div className="flex gap-3 pt-2">
        <button type="button" onClick={onClose} className="flex-1 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-lg px-4 py-2 text-sm font-medium">Cancelar</button>
        <button type="button" onClick={handleSave} disabled={saving} className="flex-1 bg-primary-600 hover:bg-primary-700 text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50">Guardar</button>
      </div>
    </div>
  )
}
