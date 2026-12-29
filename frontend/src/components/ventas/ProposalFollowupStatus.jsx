import { useState } from 'react'
import api from '../../api/client'

const DAY_MS = 86400000
const EXTEND_DAYS = 15

function waitingLabel(startedAt) {
  const days = Math.floor((Date.now() - new Date(startedAt).getTime()) / DAY_MS)
  if (days <= 0) return 'Esperando respuesta desde hoy'
  return `Sin respuesta hace ${days} ${days === 1 ? 'día' : 'días'}`
}

// Cuándo se cierra solo (lo calcula el backend: `proposalClose` en GET /ventas/leads/:id).
function closeLabel({ date, waitingFor }) {
  if (waitingFor === 'action') return 'No se cierra solo mientras haya una próxima acción para hoy o más adelante.'
  if (waitingFor === 'followup') return 'No se cierra solo hasta que resuelvas el seguimiento vencido.'
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  return `Sin respuesta, pasa a Perdido y se archiva el ${label}.`
}

// Estado del seguimiento automático de la propuesta, arriba de las próximas acciones.
// Solo se ve con el lead en Propuesta y el seguimiento en marcha.
export default function ProposalFollowupStatus({ lead, onChanged }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  if (lead.status !== 'propuesta' || !lead.proposalFollowupStartedAt) return null
  const replied = !!lead.proposalRepliedAt

  async function save(request) {
    setSaving(true); setError('')
    try {
      await request()
      await onChanged()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  const setReplied = value => save(() => api.patch(`/ventas/leads/${lead.id}/followup`, { replied: value }))
  const extend = () => save(() => api.post(`/ventas/leads/${lead.id}/followup/extend`))
  const close = replied ? null : lead.proposalClose

  return (
    <div className="mb-3 rounded-lg bg-gray-50 dark:bg-gray-700/40 px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-sm">
          <div className="font-medium text-gray-800 dark:text-gray-200">
            {replied ? 'El cliente respondió' : waitingLabel(lead.proposalFollowupStartedAt)}
          </div>
          <div className="text-xs text-gray-500 dark:text-gray-400">
            {replied
              ? 'El seguimiento está cortado. Si se vuelve a enfriar, retomalo.'
              : 'Los seguimientos se crean solos hasta que marques que respondió.'}
          </div>
        </div>
        <button
          onClick={() => setReplied(!replied)}
          disabled={saving}
          className="shrink-0 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-gray-700 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
        >
          {saving ? 'Guardando…' : replied ? 'Retomar' : 'Respondió'}
        </button>
      </div>
      {close && (
        <div className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
          {closeLabel(close)}
          {!close.waitingFor && (
            <button onClick={extend} disabled={saving} className="ml-1.5 font-semibold text-primary-600 hover:text-primary-700 dark:text-primary-400 disabled:opacity-60">
              Dar {EXTEND_DAYS} días más
            </button>
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{error}</p>}
    </div>
  )
}
