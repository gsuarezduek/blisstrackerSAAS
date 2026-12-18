import { dueDateShortcuts, todayYMD } from '../../utils/format'

// Selector de fecha límite (Task.dueDate): atajos Hoy · Mañana · Viernes · Próx. lunes
// + un <input type="date"> para cualquier otra. Controlado: `value` es "YYYY-MM-DD" o ''.
// `min` por default es hoy (el backend rechaza una fecha pasada, salvo que la tarea ya
// la tenga — ver lib/taskDueDate.js). Lo usan AddTaskModal, el modal "Crear tarea" de
// Marketing y el editor del detalle de la tarea (TaskDueDateEditor).
export default function DueDatePicker({ value, onChange, min, autoFocus = false }) {
  const minDate = min || todayYMD()
  const shortcuts = dueDateShortcuts().filter(s => s.value >= minDate)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {shortcuts.map(s => (
        <button
          key={s.key}
          type="button"
          onClick={() => onChange(s.value)}
          aria-pressed={value === s.value}
          className={`text-xs font-medium px-2.5 py-1 rounded-full border transition-colors ${value === s.value
            ? 'bg-primary-600 border-primary-600 text-white'
            : 'border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-primary-400'}`}
        >
          {s.label}
        </button>
      ))}
      <input
        type="date"
        min={minDate}
        value={value || ''}
        autoFocus={autoFocus}
        onChange={e => onChange(e.target.value)}
        aria-label="Fecha límite"
        className="text-xs px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400"
      />
      {value && (
        <button type="button" onClick={() => onChange('')}
          className="text-xs text-gray-400 hover:text-red-500 dark:hover:text-red-400 px-1">
          Quitar
        </button>
      )}
    </div>
  )
}
