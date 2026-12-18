import { useState } from 'react'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { fmtDueDate, dueToneClass, todayYMD } from '../../utils/format'
import { AlarmClock } from 'lucide-react'
import { Icon } from '../ui/Icon'
import DueDatePicker from './DueDatePicker'

// Fecha límite en el detalle de la tarea (TaskCommentsModal). Usa su endpoint propio,
// PATCH /tasks/:id/due-date, y no el formulario de edición general: además del
// responsable y admin/owner la puede cambiar quien delegó la tarea (que no puede editar
// el resto), y el backend le avisa a la otra parte. Mismo criterio de permiso acá.
export default function TaskDueDateEditor({ task, onSaved }) {
  const { user } = useAuth()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(task.dueDate || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const done = task.status === 'COMPLETED'
  const canSet = !!user && !done && (user.isAdmin || user.id === task.userId || user.id === task.createdById)
  const info = task.dueDate ? fmtDueDate(task.dueDate) : null
  const delegated = task.createdById != null && task.createdById !== task.userId

  // Completada y sin fecha: no hay nada que mostrar.
  if (!task.dueDate && !canSet) return null

  async function save(next) {
    setSaving(true)
    setError('')
    try {
      const { data } = await api.patch(`/tasks/${task.id}/due-date`, { dueDate: next || null })
      setEditing(false)
      onSaved?.(data)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar la fecha límite')
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    // Si la tarea ya está vencida, el mínimo del calendario es hoy igual: moverla a otra
    // fecha pasada no tiene sentido (y el backend lo rechaza).
    const min = task.scheduledFor && task.scheduledFor > todayYMD() ? task.scheduledFor : todayYMD()
    return (
      <div className="mt-2 p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 space-y-2">
        <p className="text-xs font-medium text-gray-600 dark:text-gray-300">Fecha límite</p>
        <DueDatePicker value={value} onChange={setValue} min={min} />
        {delegated && <p className="text-[11px] text-gray-400 dark:text-gray-500">Le avisamos del cambio a la otra persona de la tarea.</p>}
        {error && <p className="text-xs text-red-500">{error}</p>}
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => save(value)} disabled={saving || (value || '') === (task.dueDate || '')}
            className="text-xs px-3 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors">
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
          <button type="button" onClick={() => { setEditing(false); setValue(task.dueDate || ''); setError('') }}
            className="text-xs px-3 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors">
            Cancelar
          </button>
        </div>
      </div>
    )
  }

  return (
    <p className="mt-1 text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5 flex-wrap">
      <Icon as={AlarmClock} size={12} />
      {task.dueDate ? (
        <>
          <span>Fecha límite: {new Date(`${task.dueDate}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          {!done && <span className={dueToneClass(info)}>· {info.text}</span>}
        </>
      ) : (
        <span>Sin fecha límite</span>
      )}
      {canSet && (
        <button type="button" onClick={() => { setValue(task.dueDate || ''); setEditing(true) }}
          className="font-medium text-primary-600 dark:text-primary-400 hover:underline">
          {task.dueDate ? 'Cambiar' : 'Poner una'}
        </button>
      )}
    </p>
  )
}
