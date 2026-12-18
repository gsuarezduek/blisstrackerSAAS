import { AlarmClock } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { fmtDueDate, dueToneClass } from '../../utils/format'

// Chip de fecha límite (Task.dueDate): "vence mañana", "venció hace 2 días"… con el
// semáforo rojo / naranja / gris de fmtDueDate. Lo usan TaskCard, NowCard y la pestaña
// Tareas del proyecto. Una tarea completada no lo muestra: ya no vence.
export default function DueDateBadge({ task, size = 13, className = '' }) {
  if (!task?.dueDate || task.status === 'COMPLETED') return null
  const info = fmtDueDate(task.dueDate)
  const full = new Date(`${task.dueDate}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return (
    <span className={`inline-flex items-center gap-1 ${dueToneClass(info)} ${className}`} title={`Fecha límite: ${full}`}>
      <Icon as={AlarmClock} size={size} />{info.text}
    </span>
  )
}
