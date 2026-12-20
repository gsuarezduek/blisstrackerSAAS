import { shortcutsFromDay, todayYMD } from '../../utils/format'

// Selector de fecha: atajos Hoy · Mañana · Viernes · Próx. lunes + un <input type="date">
// para cualquier otra. Controlado: `value` es "YYYY-MM-DD" o ''. Es el ÚNICO selector de
// fecha al crear una tarea — lo usan la fecha límite (Task.dueDate) y el "La hago" de la
// sección Cuándo (TaskWhenSection), y el editor del detalle (TaskDueDateEditor).
// `min` por default es hoy (el backend rechaza una fecha límite pasada, salvo que la tarea
// ya la tenga — ver lib/taskDueDate.js). `today` permite pasar el "hoy" de la zona del
// workspace; `clearable` muestra "Quitar"; `children` se agrega al final de los atajos.
export default function DueDatePicker({ value, onChange, min, today, autoFocus = false, clearable = true, ariaLabel = 'Fecha límite', children }) {
  const base = today || todayYMD()
  const minDate = min || base
  const shortcuts = shortcutsFromDay(base).filter(s => s.value >= minDate)
  // Una fecha elegida en el calendario (no con un atajo): el campo queda marcado como
  // la opción elegida, igual que un atajo.
  const customPicked = !!value && !shortcuts.some(s => s.value === value)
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
        aria-label={ariaLabel}
        className={`text-xs px-2 py-1 rounded-lg border bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400 ${customPicked
          ? 'border-primary-500 ring-1 ring-primary-500'
          : 'border-gray-200 dark:border-gray-600'}`}
      />
      {children}
      {clearable && value && (
        <button type="button" onClick={() => onChange('')}
          className="text-xs text-gray-400 hover:text-red-500 dark:hover:text-red-400 px-1">
          Quitar
        </button>
      )}
    </div>
  )
}
