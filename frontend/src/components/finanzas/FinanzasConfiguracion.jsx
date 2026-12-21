import { useEffect, useState, useCallback } from 'react'
import { Plus, Pencil, Search, GripVertical } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { Card, CardHeader, TextButton } from '../../pages/project-detail/ui.jsx'
import ConfirmModal from '../ConfirmModal'
import api from '../../api/client'
import { fmtMoney } from '../../utils/format'
import { ACCOUNT_TYPES, accountTypeLabel, TAX_APPLIES_TO, taxBaseTypeLabel, issuerTaxConditionLabel, issuerEnvironmentLabel } from './financeCatalog'
import AccountModal from './AccountModal'
import TaxModal from './TaxModal'
import IssuerModal from './IssuerModal'
import ItemModal from './ItemModal'
import FinanceAuditLogPanel from './FinanceAuditLogPanel'
import CollapsibleCard from './CollapsibleCard'
import { matchesSearch } from '../../utils/textSearch'

const input = 'border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

export default function FinanzasConfiguracion({ onBack }) {
  const [accounts, setAccounts]     = useState([])
  const [issuers, setIssuers]       = useState([])
  const [categories, setCategories] = useState([])
  const [items, setItems]           = useState([])
  const [taxes, setTaxes]           = useState([])
  const [loading, setLoading]       = useState(true)

  const loadAll = useCallback(async () => {
    const [a, is, c, i, t] = await Promise.all([
      api.get('/finanzas/accounts'),
      api.get('/finanzas/issuers'),
      api.get('/finanzas/categories'),
      api.get('/finanzas/items', { params: { withCounts: 'true' } }),
      api.get('/finanzas/taxes'),
    ])
    setAccounts(a.data)
    setIssuers(is.data)
    setCategories(c.data)
    setItems(i.data)
    setTaxes(t.data)
    setLoading(false)
  }, [])

  useEffect(() => { loadAll() }, [loadAll])

  return (
    <div>
      <TextButton onClick={onBack} className="mb-2">← Volver a Finanzas</TextButton>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Configuración de Finanzas</h1>
      <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 mb-6">Lo que cargás acá aparece como opción al registrar un movimiento</p>

      {loading ? (
        <div className="text-sm text-gray-400 py-10 text-center">Cargando…</div>
      ) : (
        <div className="space-y-6">
          {/* Todo a ancho completo, en orden de uso: los items son lo que más
              se toca; el resto es configuración que se arma una vez. */}
          <ItemsPanel items={items} categories={categories} onChanged={loadAll} />
          <AccountsPanel accounts={accounts} taxes={taxes} issuers={issuers} onChanged={loadAll} />
          <CategoriesPanel categories={categories} onChanged={loadAll} />
          <TaxesPanel taxes={taxes} onChanged={loadAll} />
          <IssuersPanel issuers={issuers} onChanged={loadAll} />
          <FinanceAuditLogPanel />
        </div>
      )}
    </div>
  )
}

// Mueve `dragId` al lugar de `targetId`: arrastrada hacia abajo queda debajo
// del destino, hacia arriba queda encima.
export function moveAccount(list, dragId, targetId) {
  const from = list.findIndex(a => a.id === dragId)
  const to = list.findIndex(a => a.id === targetId)
  if (from === -1 || to === -1 || from === to) return list
  const next = [...list]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

// ─── Cuentas ──────────────────────────────────────────────────────────────
// El orden se cambia arrastrando la tarjeta (drag & drop nativo, mismo patrón
// que los avatares de SuperAdmin) y manda en todo listado de cuentas: Saldos,
// los selectores de "+ Cargar", los filtros y el Resumen.
function AccountsPanel({ accounts, taxes, issuers, onChanged }) {
  const [modalAccount, setModalAccount] = useState(undefined) // undefined = cerrado, null = nueva, obj = editar
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [order, setOrder] = useState(accounts)
  const [dragId, setDragId] = useState(null)
  const [overId, setOverId] = useState(null)

  useEffect(() => { setOrder(accounts) }, [accounts])

  function endDrag() { setDragId(null); setOverId(null) }

  async function handleDrop(targetId) {
    const next = moveAccount(order, dragId, targetId)
    endDrag()
    if (next === order) return
    const previous = order
    setOrder(next) // optimista: la tarjeta queda donde se soltó mientras guarda
    try {
      await api.put('/finanzas/accounts/reorder', { orderedIds: next.map(a => a.id) })
    } catch (err) {
      setOrder(previous)
      alert(err.response?.data?.error || 'No se pudo guardar el orden')
    }
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/finanzas/accounts/${toDelete.id}`)
      setToDelete(null)
      onChanged()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo eliminar')
    } finally { setDeleting(false) }
  }

  return (
    <Card className="flex flex-col">
      <CardHeader title="Bancos y cuentas" action={
        <TextButton onClick={() => setModalAccount(null)}><Icon as={Plus} size={14} className="inline -mt-0.5 mr-0.5" />Agregar</TextButton>
      } />
      {order.length > 1 && <p className="px-4 text-xs text-gray-400 -mt-1 mb-2">Arrastrá una cuenta para cambiar el orden — ese orden se usa en Saldos, los selectores y el Resumen</p>}
      <div className="px-4 pb-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
        {order.length === 0 && <p className="text-sm text-gray-400 py-4 text-center md:col-span-2 xl:col-span-3">Sin cuentas todavía.</p>}
        {order.map(a => {
          // En grilla, el destino se marca con un anillo (antes, en una sola
          // columna, era una línea arriba o abajo).
          const isTarget = overId === a.id && dragId != null && dragId !== a.id
          const guide = isTarget ? 'ring-2 ring-primary-500' : ''
          return (
          <div key={a.id} data-testid={`account-row-${a.id}`} draggable
            onDragStart={e => { setDragId(a.id); e.dataTransfer.effectAllowed = 'move' }}
            onDragOver={e => { e.preventDefault(); if (overId !== a.id) setOverId(a.id) }}
            onDrop={e => { e.preventDefault(); handleDrop(a.id) }}
            onDragEnd={endDrag}
            className={`flex items-center justify-between gap-2 rounded-xl border border-gray-200 dark:border-gray-700 px-3 py-2 bg-white dark:bg-gray-800 ${!a.active ? 'opacity-50' : ''} ${dragId === a.id ? 'opacity-40' : ''} ${guide}`}>
            <span className="text-gray-300 dark:text-gray-600 cursor-grab active:cursor-grabbing shrink-0 -ml-1" aria-hidden="true"><Icon as={GripVertical} size={14} /></span>
            <button onClick={() => setModalAccount(a)} className="text-left flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{a.name}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {accountTypeLabel(a.type)} · {a._count?.movements ?? 0} movimiento{a._count?.movements === 1 ? '' : 's'} · {a.taxes?.length || 0} impuesto{a.taxes?.length === 1 ? '' : 's'}
                {a.hasInvestments && ' · Con fondos'}
                {a.balanceGroup === 'investment' && ' · Inversión'}
                {a.issuer && ` · ${a.issuer.name}`}
              </p>
            </button>
            <span className="text-xs font-medium text-gray-400 shrink-0">{a.currency}</span>
            <button onClick={() => setModalAccount(a)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 shrink-0"><Icon as={Pencil} size={14} /></button>
          </div>
          )
        })}
      </div>

      {modalAccount !== undefined && (
        <AccountModal account={modalAccount} allTaxes={taxes} issuers={issuers}
          onClose={() => setModalAccount(undefined)}
          onSaved={() => { setModalAccount(undefined); onChanged() }}
          onDelete={modalAccount ? () => { setToDelete(modalAccount); setModalAccount(undefined) } : undefined}
        />
      )}
      <ConfirmModal open={!!toDelete} title="Eliminar cuenta" message={`¿Eliminar "${toDelete?.name}"? Esta acción no se puede deshacer.`}
        loading={deleting} onConfirm={handleDelete} onCancel={() => setToDelete(null)} />
    </Card>
  )
}

// ─── Categorías ───────────────────────────────────────────────────────────
function CategoriesPanel({ categories, onChanged }) {
  const income  = categories.filter(c => c.type === 'income')
  const expense = categories.filter(c => c.type === 'expense')
  const [adding, setAdding] = useState(null) // 'income' | 'expense' | null
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null) // categoría en edición de nombre
  const [editName, setEditName] = useState('')
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

  async function submit(type) {
    if (!name.trim()) return
    setSaving(true); setError('')
    try {
      await api.post('/finanzas/categories', { name: name.trim(), type })
      setName(''); setAdding(null)
      onChanged()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo crear')
    } finally { setSaving(false) }
  }

  async function toggleActive(cat) {
    try {
      await api.patch(`/finanzas/categories/${cat.id}`, { active: !cat.active })
      onChanged()
    } catch (err) { alert(err.response?.data?.error || 'No se pudo actualizar') }
  }

  function startEdit(cat) { setEditing(cat.id); setEditName(cat.name) }

  async function saveEdit(cat) {
    if (!editName.trim()) return
    try {
      await api.patch(`/finanzas/categories/${cat.id}`, { name: editName.trim() })
      setEditing(null)
      onChanged()
    } catch (err) { alert(err.response?.data?.error || 'No se pudo renombrar') }
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/finanzas/categories/${toDelete.id}`)
      setToDelete(null)
      onChanged()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo eliminar')
    } finally { setDeleting(false) }
  }

  function Section({ label, type, list }) {
    return (
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <p className={`text-xs font-semibold uppercase tracking-wide ${type === 'income' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>{label}</p>
          <TextButton onClick={() => { setAdding(adding === type ? null : type); setError('') }}><Icon as={Plus} size={13} className="inline -mt-0.5" /></TextButton>
        </div>
        <ul className="space-y-1 mb-2">
          {list.map(c => (
            <li key={c.id} className={`flex items-center justify-between gap-1.5 text-sm ${!c.active ? 'opacity-40' : ''}`}>
              {editing === c.id ? (
                <div className="flex items-center gap-1 flex-1">
                  <input autoFocus className="flex-1 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-2 py-1 text-sm"
                    value={editName} onChange={e => setEditName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') saveEdit(c); if (e.key === 'Escape') setEditing(null) }} />
                  <button onClick={() => saveEdit(c)} className="text-primary-600 dark:text-primary-400 text-xs font-medium shrink-0">✓</button>
                  <button onClick={() => setEditing(null)} className="text-gray-400 text-xs shrink-0">×</button>
                </div>
              ) : (
                <button onClick={() => startEdit(c)} className="text-gray-700 dark:text-gray-300 truncate text-left hover:underline">{c.name}</button>
              )}
              {editing !== c.id && (
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => toggleActive(c)} className="text-[11px] text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                    {c.active ? 'Desactivar' : 'Activar'}
                  </button>
                  <button onClick={() => setToDelete(c)} className="text-[11px] text-gray-400 hover:text-red-500">Eliminar</button>
                </div>
              )}
            </li>
          ))}
          {list.length === 0 && <li className="text-xs text-gray-400">Sin categorías.</li>}
        </ul>
        {adding === type && (
          <div className="flex gap-1.5 mb-2">
            <input autoFocus className={`${input} flex-1 py-1.5`} placeholder="Nombre" value={name}
              onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && submit(type)} />
            <button disabled={saving} onClick={() => submit(type)} className="bg-primary-600 hover:bg-primary-700 text-white rounded-lg px-2.5 text-sm shrink-0 disabled:opacity-50">✓</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <Card>
      <CardHeader title="Categorías" />
      <p className="px-4 text-xs text-gray-400 -mt-1 mb-2">Agrupan los movimientos en Ingresos, Egresos y el Resumen. Tocá un nombre para renombrarla</p>
      {error && <p className="px-4 text-xs text-red-500 mb-2">{error}</p>}
      <div className="px-4 pb-4 grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
        <Section label="Ingresos" type="income" list={income} />
        <Section label="Egresos" type="expense" list={expense} />
      </div>
      <ConfirmModal open={!!toDelete} title="Eliminar categoría" message={`¿Eliminar "${toDelete?.name}"? Esta acción no se puede deshacer.`}
        loading={deleting} onConfirm={handleDelete} onCancel={() => setToDelete(null)} />
    </Card>
  )
}

// ─── Items ────────────────────────────────────────────────────────────────
// Lo principal de la configuración: va primero y a ancho completo. "Cliente"
// es `tracksAccount` (cuenta corriente: facturas, cobros y saldo); "Activo"
// es otra cosa — un item inactivo deja de ofrecerse en los selectores pero
// conserva su historial. Por eso la tabla los muestra en columnas separadas.
// Ingresos y Egresos van en pestañas (antes eran dos grupos en la misma
// tabla y había que bajar para encontrar dónde empezaban los egresos).
const ITEM_TYPE_TABS = [
  { type: 'income',  label: 'Ingresos' },
  { type: 'expense', label: 'Egresos' },
]

const ITEM_KIND_FILTERS = [
  { key: 'all',      label: 'Todos' },
  { key: 'customer', label: 'Clientes' },
  { key: 'other',    label: 'No clientes' },
]

// "12 movimientos · 3 facturas" / "Sin uso". Sin uso = se puede borrar de
// verdad (si además no tiene extras ni próximas acciones, que el backend
// vuelve a chequear al borrar).
export function itemUsageLabel(item) {
  if (!item._count) return '—'
  const { movements = 0, invoices = 0 } = item._count
  const parts = []
  if (movements) parts.push(`${movements} movimiento${movements === 1 ? '' : 's'}`)
  if (invoices) parts.push(`${invoices} factura${invoices === 1 ? '' : 's'}`)
  return parts.length ? parts.join(' · ') : 'Sin uso'
}

function ItemsPanel({ items, categories, onChanged }) {
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [tab, setTab] = useState('income')
  const [showInactive, setShowInactive] = useState(false)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [categoryId, setCategoryId] = useState('')
  // "Cliente" viene marcado: es el caso más común. Mientras no se toque a
  // mano, sigue a la categoría elegida — una categoría de egreso (alquiler,
  // software) lo desmarca, porque un item de gasto marcado como cliente
  // aparecería en Clientes y, una vez usado, ya no se puede desmarcar.
  const [tracksAccount, setTracksAccount] = useState(true)
  const [tracksTouched, setTracksTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [modalItem, setModalItem] = useState(undefined) // undefined = cerrado, obj = editar
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

  const inactiveCount = items.filter(i => !i.active).length
  const filtered = items.filter(i =>
    matchesSearch(i.name, search)
    && (showInactive || i.active)
    && (kind === 'all' || (kind === 'customer' ? i.tracksAccount : !i.tracksAccount))
  )
  // El conteo de cada pestaña respeta búsqueda y filtros: así se ve si lo que
  // se busca está en la otra.
  const countByType = type => filtered.filter(i => i.category?.type === type).length
  const visible = filtered.filter(i => i.category?.type === tab)
  const otherTab = ITEM_TYPE_TABS.find(t => t.type !== tab)
  const otherCount = countByType(otherTab.type)

  function resetForm() {
    setName(''); setCategoryId(''); setTracksAccount(true); setTracksTouched(false); setError('')
  }

  function handleCategoryChange(v) {
    setCategoryId(v)
    if (tracksTouched) return
    const cat = categories.find(c => c.id === Number(v))
    setTracksAccount(cat ? cat.type === 'income' : true)
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/finanzas/items/${toDelete.id}`)
      setToDelete(null)
      onChanged()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo eliminar')
    } finally { setDeleting(false) }
  }

  async function submit() {
    if (!name.trim() || !categoryId) { setError('Nombre y categoría habitual son obligatorios'); return }
    setSaving(true); setError('')
    try {
      await api.post('/finanzas/items', { name: name.trim(), categoryId: Number(categoryId), tracksAccount })
      // Que el item nuevo quede a la vista aunque sea del otro tipo.
      const cat = categories.find(c => c.id === Number(categoryId))
      if (cat) setTab(cat.type)
      resetForm()
      onChanged()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo crear')
    } finally { setSaving(false) }
  }

  return (
    <Card>
      <CardHeader title={`Items (${items.filter(i => i.active).length})`} action={
        !adding && <TextButton onClick={() => setAdding(true)}><Icon as={Plus} size={14} className="inline -mt-0.5 mr-0.5" />Nuevo item</TextButton>
      } />
      <p className="px-4 text-xs text-gray-400 -mt-1 mb-3">A qué corresponde cada ingreso o egreso. Los marcados como cliente tienen cuenta corriente: facturas, cobros y saldo</p>

      {adding && (
        <div className="mx-4 mb-3 bg-gray-50 dark:bg-gray-900/40 rounded-xl p-3">
          <div className="flex flex-col md:flex-row md:items-center gap-2">
            <input autoFocus className={`${input} md:flex-1`} placeholder="Nombre" value={name}
              onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && submit()} />
            <select className={`${input} md:w-72`} value={categoryId} onChange={e => handleCategoryChange(e.target.value)}>
              <option value="">Categoría habitual…</option>
              {['income', 'expense'].map(type => (
                <optgroup key={type} label={type === 'income' ? 'Ingresos' : 'Egresos'}>
                  {categories.filter(c => c.active && c.type === type).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </optgroup>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 shrink-0 md:px-2">
              <input type="checkbox" checked={tracksAccount} onChange={e => { setTracksAccount(e.target.checked); setTracksTouched(true) }} />
              Cliente
            </label>
            <div className="flex gap-2 shrink-0">
              <button onClick={() => { resetForm(); setAdding(false) }} className="border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg px-3 py-2 text-sm font-medium">Cancelar</button>
              <button disabled={saving} onClick={submit} className="bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-lg px-4 py-2 text-sm disabled:opacity-50">Agregar</button>
            </div>
          </div>
          {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
        </div>
      )}

      <div role="tablist" aria-label="Tipo de item" className="mx-4 mb-3 flex gap-4 border-b border-gray-200 dark:border-gray-700">
        {ITEM_TYPE_TABS.map(t => {
          const active = tab === t.type
          const color = t.type === 'income'
            ? 'border-green-500 text-green-700 dark:text-green-400'
            : 'border-red-500 text-red-700 dark:text-red-400'
          return (
            <button key={t.type} type="button" role="tab" aria-selected={active} onClick={() => setTab(t.type)}
              className={`-mb-px border-b-2 px-1 pb-2 text-sm font-medium ${active ? color : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}>
              {t.label} <span className="text-xs font-normal opacity-70">({countByType(t.type)})</span>
            </button>
          )
        })}
      </div>

      <div className="px-4 mb-2 flex flex-col sm:flex-row sm:items-center gap-2">
        <div className="relative sm:w-72">
          <Icon as={Search} size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input className={`${input} w-full pl-8`} placeholder="Buscar item…" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5 self-start sm:self-auto">
          {ITEM_KIND_FILTERS.map(f => (
            <button key={f.key} onClick={() => setKind(f.key)}
              className={`px-3 py-1 text-xs font-medium rounded-md ${kind === f.key ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300' : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}`}>
              {f.label}
            </button>
          ))}
        </div>
        {inactiveCount > 0 && (
          <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 sm:ml-auto">
            <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
            Mostrar inactivos ({inactiveCount})
          </label>
        )}
      </div>

      <div className="px-4 pb-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400">
              <th className="pb-1.5 font-medium">Item</th>
              <th className="pb-1.5 font-medium">Categoría habitual</th>
              <th className="pb-1.5 font-medium">Cliente</th>
              <th className="pb-1.5 font-medium">Uso</th>
              <th className="pb-1.5 font-medium">Estado</th>
              <th className="pb-1.5 font-medium text-right sr-only">Editar</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(i => (
              <tr key={i.id} onClick={() => setModalItem(i)}
                className="border-t border-gray-100 dark:border-gray-700 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40">
                <td className={`py-2 pr-3 ${i.active ? 'text-gray-900 dark:text-white' : 'text-gray-400'}`}>{i.name}</td>
                <td className="py-2 pr-3 text-gray-500 dark:text-gray-400">{i.category?.name}</td>
                <td className="py-2 pr-3">
                  {i.tracksAccount && <span className="text-[11px] bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300 rounded-full px-2 py-0.5">Cliente</span>}
                </td>
                <td className="py-2 pr-3 text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">{itemUsageLabel(i)}</td>
                <td className="py-2 pr-3">
                  {i.active
                    ? <span className="text-[11px] text-green-600 dark:text-green-400">Activo</span>
                    : <span className="text-[11px] bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400 rounded-full px-2 py-0.5">Inactivo</span>}
                </td>
                <td className="py-2 text-right">
                  <button onClick={e => { e.stopPropagation(); setModalItem(i) }} aria-label={`Editar ${i.name}`}
                    className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"><Icon as={Pencil} size={14} /></button>
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr><td colSpan={6} className="text-center text-xs text-gray-400 py-6">
                {items.length === 0 ? 'Sin items todavía.'
                  : otherCount > 0 ? <>Ninguno en esta pestaña. <button type="button" onClick={() => setTab(otherTab.type)} className="text-primary-600 hover:underline dark:text-primary-400">Ver {otherCount} en {otherTab.label}</button></>
                  : search || kind !== 'all' ? 'Ningún item coincide con el filtro.'
                  : `Sin items de ${tab === 'income' ? 'ingresos' : 'egresos'} todavía.`}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {modalItem !== undefined && (
        <ItemModal item={modalItem} categories={categories}
          onClose={() => setModalItem(undefined)}
          onSaved={() => { setModalItem(undefined); onChanged() }}
          onDelete={() => { setToDelete(modalItem); setModalItem(undefined) }}
        />
      )}
      <ConfirmModal open={!!toDelete} title="Eliminar item" message={`¿Eliminar "${toDelete?.name}"? Esta acción no se puede deshacer.`}
        loading={deleting} onConfirm={handleDelete} onCancel={() => setToDelete(null)} />
    </Card>
  )
}

// ─── Catálogo de impuestos ──────────────────────────────────────────────────
function TaxesPanel({ taxes, onChanged }) {
  const [modalTax, setModalTax] = useState(undefined)
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/finanzas/taxes/${toDelete.id}`)
      setToDelete(null)
      onChanged()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo eliminar')
    } finally { setDeleting(false) }
  }

  // Los modales van fuera de la tarjeta: "Agregar" funciona también plegada.
  return (
    <>
    <CollapsibleCard id="impuestos" title="Catálogo de impuestos"
      summary={`${taxes.filter(t => t.active).length} impuesto${taxes.filter(t => t.active).length === 1 ? '' : 's'}`}
      action={<TextButton onClick={() => setModalTax(null)}><Icon as={Plus} size={14} className="inline -mt-0.5 mr-0.5" />Agregar</TextButton>}>
      <p className="px-4 text-xs text-gray-400 -mt-1 mb-2">Después en cada banco tildás cuáles le corresponden</p>
      <div className="px-4 pb-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400">
              <th className="pb-2 font-medium">Nombre</th>
              <th className="pb-2 font-medium">%</th>
              <th className="pb-2 font-medium">Aplica a</th>
              <th className="pb-2 font-medium">Se calcula sobre</th>
              <th className="pb-2 font-medium text-right">Editar</th>
            </tr>
          </thead>
          <tbody>
            {taxes.map(t => (
              <tr key={t.id} className={`border-t border-gray-100 dark:border-gray-700 ${!t.active ? 'opacity-40' : ''}`}>
                <td className="py-2 text-gray-900 dark:text-white">{t.name}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{Number(t.percentage).toLocaleString('es-AR', { maximumFractionDigits: 3 })}%</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{TAX_APPLIES_TO.find(o => o.key === t.appliesTo)?.label}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{t.baseType === 'other_tax' ? (t.baseTax?.name || '—') : taxBaseTypeLabel(t.baseType)}</td>
                <td className="py-2 text-right">
                  <TextButton onClick={() => setModalTax(t)}>Editar</TextButton>
                </td>
              </tr>
            ))}
            {taxes.length === 0 && <tr><td colSpan={5} className="text-center text-xs text-gray-400 py-4">Sin impuestos cargados.</td></tr>}
          </tbody>
        </table>
      </div>
    </CollapsibleCard>

      {modalTax !== undefined && (
        <TaxModal tax={modalTax} allTaxes={taxes}
          onClose={() => setModalTax(undefined)}
          onSaved={() => { setModalTax(undefined); onChanged() }}
          onDelete={modalTax ? () => { setToDelete(modalTax); setModalTax(undefined) } : undefined}
        />
      )}
      <ConfirmModal open={!!toDelete} title="Eliminar impuesto" message={`¿Eliminar "${toDelete?.name}"? Esta acción no se puede deshacer.`}
        loading={deleting} onConfirm={handleDelete} onCancel={() => setToDelete(null)} />
    </>
  )
}

// ─── Emisores (facturación electrónica AFIP/ARCA) ──────────────────────────
function IssuersPanel({ issuers, onChanged }) {
  const [modalIssuer, setModalIssuer] = useState(undefined)
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/finanzas/issuers/${toDelete.id}`)
      setToDelete(null)
      onChanged()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo eliminar')
    } finally { setDeleting(false) }
  }

  const activeIssuers = issuers.filter(is => is.active)
  return (
    <>
    <CollapsibleCard id="emisores" title="Emisores (facturación electrónica)"
      summary={activeIssuers.length === 0 ? 'sin emisores' : activeIssuers.map(is => is.name).join(', ')}
      action={<TextButton onClick={() => setModalIssuer(null)}><Icon as={Plus} size={14} className="inline -mt-0.5 mr-0.5" />Agregar</TextButton>}>
      <p className="px-4 text-xs text-gray-400 -mt-1 mb-2">Las razones sociales/CUIT propios desde los que se puede facturar — cada cliente elige uno como habitual</p>
      <div className="px-4 pb-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400">
              <th className="pb-2 font-medium">Nombre</th>
              <th className="pb-2 font-medium">CUIT</th>
              <th className="pb-2 font-medium">Condición</th>
              <th className="pb-2 font-medium">Pto. venta</th>
              <th className="pb-2 font-medium">Ambiente</th>
              <th className="pb-2 font-medium">Estado</th>
              <th className="pb-2 font-medium text-right">Editar</th>
            </tr>
          </thead>
          <tbody>
            {issuers.map(is => (
              <tr key={is.id} className={`border-t border-gray-100 dark:border-gray-700 ${!is.active ? 'opacity-40' : ''}`}>
                <td className="py-2 text-gray-900 dark:text-white">{is.name}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{is.cuit}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{issuerTaxConditionLabel(is.taxCondition)}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{is.salesPoint}</td>
                <td className="py-2 text-gray-500 dark:text-gray-400">
                  <span className={`text-[11px] rounded-full px-2 py-0.5 ${is.environment === 'production' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'}`}>
                    {issuerEnvironmentLabel(is.environment)}
                  </span>
                </td>
                <td className="py-2 text-gray-500 dark:text-gray-400">{is.active ? 'Activo' : 'Inactivo'}</td>
                <td className="py-2 text-right">
                  <TextButton onClick={() => setModalIssuer(is)}>Editar</TextButton>
                </td>
              </tr>
            ))}
            {issuers.length === 0 && <tr><td colSpan={7} className="text-center text-xs text-gray-400 py-4">Sin emisores cargados.</td></tr>}
          </tbody>
        </table>
      </div>
    </CollapsibleCard>

      {modalIssuer !== undefined && (
        <IssuerModal issuer={modalIssuer}
          onClose={() => setModalIssuer(undefined)}
          onSaved={() => { setModalIssuer(undefined); onChanged() }}
          onDelete={modalIssuer ? () => { setToDelete(modalIssuer); setModalIssuer(undefined) } : undefined}
        />
      )}
      <ConfirmModal open={!!toDelete} title="Eliminar emisor" message={`¿Eliminar "${toDelete?.name}"? Esta acción no se puede deshacer.`}
        loading={deleting} onConfirm={handleDelete} onCancel={() => setToDelete(null)} />
    </>
  )
}
