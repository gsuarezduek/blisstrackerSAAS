import { useState, useEffect } from 'react'
import api from '../../api/client'

/** ¿El backend rechazó el cambio porque el lead no tiene responsable? */
export function isOwnerRequired(err) {
  return err?.response?.data?.code === 'OWNER_REQUIRED'
}

// Con el seguimiento de propuestas prendido, un lead no pasa a Propuesta sin
// responsable (es a quien se le crean los seguimientos). Pide uno y reintenta.
export default function OwnerRequiredModal({ open, onConfirm, onCancel }) {
  const [team, setTeam] = useState([])
  const [ownerId, setOwnerId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setOwnerId(''); setError(''); setSaving(false)
    api.get('/ventas/team')
      .then(({ data }) => setTeam(data || []))
      .catch(() => setError('No se pudo cargar el equipo'))
  }, [open])

  if (!open) return null

  async function submit() {
    setSaving(true); setError('')
    try {
      await onConfirm(Number(ownerId))
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onCancel}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-6 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-bold text-gray-900 dark:text-white">¿Quién sigue esta propuesta?</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">El lead no tiene responsable. A quien elijas se le crean los seguimientos hasta que el cliente responda.</p>
        </div>
        <select
          aria-label="Responsable"
          autoFocus
          value={ownerId}
          onChange={e => setOwnerId(e.target.value)}
          className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
        >
          <option value="">Elegí un responsable…</option>
          {team.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex gap-3">
          <button onClick={onCancel} disabled={saving} className="flex-1 border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-xl py-2.5 text-sm font-medium disabled:opacity-60">Cancelar</button>
          <button onClick={submit} disabled={!ownerId || saving} className="flex-1 bg-primary-600 hover:bg-primary-700 text-white rounded-xl py-2.5 text-sm font-medium disabled:opacity-60">{saving ? 'Un momento…' : 'Pasar a Propuesta'}</button>
        </div>
      </div>
    </div>
  )
}
