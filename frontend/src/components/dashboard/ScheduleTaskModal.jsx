import { useState } from 'react'
import api from '../../api/client'
import useWorkspaceToday from '../../hooks/useWorkspaceToday'
import { addDaysYMD } from '../../utils/todayInTz'
import { fmtDay } from '../../lib/taskWhen'
import DueDatePicker from './DueDatePicker'

// "Programar para otro día": convierte una tarea de hoy (o del Backlog, o arrastrada) en
// una tarea futura vía PATCH /tasks/:id/schedule — desaparece de las listas y vuelve sola
// ese día, con sus comentarios, adjuntos y subtareas. Las reglas (quién, qué estados, qué
// pasa con la estrella y la fecha límite) viven en el backend:
// tasks/organization.controller.js#scheduleTask. Este criterio solo decide si se ofrece.
// Las tareas de agente quedan afuera: su panel no tiene pestaña Programadas.
export function canScheduleTask(task, userId) {
  return !!task && !!userId && task.userId === userId
    && ['PENDING', 'PAUSED'].includes(task.status)
    && !task.recurrenceId
    && !task.isAgentTask
}

export default function ScheduleTaskModal({ task, onClose, onScheduled }) {
  const today = useWorkspaceToday()
  const tomorrow = addDaysYMD(today, 1)
  const [date, setDate] = useState(task.scheduledFor && task.scheduledFor > today ? task.scheduledFor : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit() {
    if (!date || saving) return
    setSaving(true)
    setError('')
    try {
      const { data } = await api.patch(`/tasks/${task.id}/schedule`, { date })
      onScheduled(data)
      onClose()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo programar la tarea')
      setSaving(false)
    }
  }

  const btn = 'rounded-xl px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60'

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[60] p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-6 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-bold text-gray-900 dark:text-white">Programar para otro día</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400 line-clamp-2">"{task.description}"</p>
        </div>

        <div>
          <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">La hago el</p>
          <DueDatePicker value={date} onChange={setDate} min={tomorrow} today={today} clearable={false} ariaLabel="Día en que la hacés" autoFocus />
        </div>

        <p className="text-sm text-gray-600 dark:text-gray-400">
          Sale de tu lista y vuelve sola {date ? `el ${fmtDay(date, today)}` : 'ese día'}. Mientras tanto la ves en la pestaña Programadas.
          {task.starred > 0 && ' Deja de estar destacada.'}
          {task.status === 'PAUSED' && ' Conserva el tiempo que ya trabajaste.'}
        </p>

        {error && <p className="text-sm text-red-500">{error}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={`${btn} text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700`}>
            Cancelar
          </button>
          <button type="button" onClick={submit} disabled={!date || saving} className={`${btn} bg-primary-600 hover:bg-primary-700 text-white`}>
            {saving ? 'Programando…' : date ? `Programar para el ${fmtDay(date, today)}` : 'Programar'}
          </button>
        </div>
      </div>
    </div>
  )
}
