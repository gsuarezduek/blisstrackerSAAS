import { useState } from 'react'
import api from '../../api/client'
import { useLeadOrigins } from './LeadOriginsContext'

const input = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'

// Sección "Orígenes" de Configuración de Ventas (admin): los orígenes propios
// del workspace (ej. un agente IA que consigue leads: "Claude Duet", "Grok"),
// sumados al catálogo base. Renombrar no toca los leads (la key es fija); borrar
// solo se puede si ningún lead lo usa. Ver controllers/ventas/origins.controller.js.
export default function ConfiguracionOrigenes() {
  const { origins, setOrigins } = useLeadOrigins()
  const [newLabel, setNewLabel] = useState('')
  const [editing, setEditing] = useState(null) // { key, label }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const custom = origins.filter(o => o.custom)
  const base = origins.filter(o => !o.custom)

  async function run(fn) {
    setBusy(true); setError('')
    try {
      const { data } = await fn()
      setOrigins(data)
      return true
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function add(e) {
    e.preventDefault()
    if (!newLabel.trim()) return
    if (await run(() => api.post('/ventas/origins', { label: newLabel }))) setNewLabel('')
  }

  async function rename(e) {
    e.preventDefault()
    if (await run(() => api.patch(`/ventas/origins/${editing.key}`, { label: editing.label }))) setEditing(null)
  }

  async function remove(o) {
    if (!window.confirm(`¿Borrar el origen "${o.label}"?`)) return
    await run(() => api.delete(`/ventas/origins/${o.key}`))
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">Orígenes propios</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
        Sumá los canales que el catálogo no tiene: un agente de IA que prospecta (ej. "Claude Duet", "Grok"), una alianza, una campaña puntual.
        Aparecen en el formulario del lead, en los filtros y en "Leads por origen" de Métricas. Los agentes conectados por MCP los ven y usan
        el que tiene su nombre cuando crean un lead que consiguieron ellos.
      </p>

      {error && <p className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2 mb-3">{error}</p>}

      {custom.length > 0 && (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700 border border-gray-200 dark:border-gray-700 rounded-xl mb-3">
          {custom.map(o => (
            <li key={o.key} className="flex items-center gap-3 px-3 py-2">
              {editing?.key === o.key ? (
                <form onSubmit={rename} className="flex-1 flex items-center gap-2">
                  <input autoFocus className={`${input} flex-1`} value={editing.label} maxLength={60}
                    onChange={e => setEditing({ ...editing, label: e.target.value })}
                    onKeyDown={e => { if (e.key === 'Escape') setEditing(null) }} />
                  <button type="submit" disabled={busy} className="text-xs font-medium text-primary-600 hover:text-primary-700 disabled:opacity-60">Guardar</button>
                  <button type="button" onClick={() => setEditing(null)} className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">Cancelar</button>
                </form>
              ) : (
                <>
                  <span className="flex-1 text-sm text-gray-800 dark:text-gray-200">{o.label}</span>
                  <span className="text-xs text-gray-400 dark:text-gray-500">{o.leadCount ?? 0} lead{o.leadCount === 1 ? '' : 's'}</span>
                  <button type="button" onClick={() => setEditing({ key: o.key, label: o.label })} className="text-xs font-medium text-primary-600 hover:text-primary-700">Renombrar</button>
                  <button type="button" disabled={busy || o.leadCount > 0} onClick={() => remove(o)}
                    title={o.leadCount > 0 ? 'Lo usan leads: cambiales el origen antes de borrarlo' : undefined}
                    className="text-xs font-medium text-red-600 hover:text-red-700 disabled:opacity-40 disabled:cursor-not-allowed">
                    Borrar
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} className="flex gap-2 mb-6">
        <input className={`${input} flex-1`} placeholder="Nombre del origen, ej. Claude Duet" value={newLabel} maxLength={60} onChange={e => setNewLabel(e.target.value)} />
        <button type="submit" disabled={busy || !newLabel.trim()} className="px-4 py-1.5 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50 rounded-lg">
          Agregar
        </button>
      </form>

      <p className="text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">Catálogo base (no se edita)</p>
      <div className="flex flex-wrap gap-1.5">
        {base.map(o => (
          <span key={o.key} className="text-xs px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">{o.label}</span>
        ))}
      </div>
    </div>
  )
}
