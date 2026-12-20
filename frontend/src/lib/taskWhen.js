// Sección "Cuándo" de crear tarea (components/dashboard/TaskWhenSection.jsx): lógica pura.
//
// Tres preguntas, siempre en este orden, que antes vivían en tres lugares del formulario:
//   - La hago        → hoy (tarea normal), otro día (Task.scheduledFor: "tarea futura") o
//                      se repite (TaskRecurrence).
//   - Horario        → Task.scheduledTime/scheduledDurationMins: bloquea la franja en el
//                      Calendario EL DÍA DE "LA HAGO" (availability.service usa scheduledFor
//                      o la fecha del WorkDay), por eso va pegado a esa fila y no a la fecha
//                      límite.
//   - Fecha límite   → Task.dueDate: para cuándo tiene que estar. No aplica a una recurrente
//                      (el vencimiento por ocurrencia es otra feature).
// El backend no cambió: se mandan los mismos campos que mandaba el formulario anterior.

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

export const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120]

// Horarios cada 15 minutos (00:00–23:45) — evita minutos sueltos tipo "9:38".
export const TIME_OPTIONS = Array.from({ length: 24 * 4 }, (_, i) => {
  const h = String(Math.floor(i / 4)).padStart(2, '0')
  const m = String((i % 4) * 15).padStart(2, '0')
  return `${h}:${m}`
})

export function initialWhen(today, defaultDueDate) {
  return {
    doOn: today,
    recurring: false,
    frequency: 'weekly', // daily | weekly | monthly | annual
    weekdays: [],        // 0=domingo … 6=sábado (solo weekly)
    recurDate: today,    // monthly usa el día, annual día + mes
    endMode: 'never',    // never | custom
    endDate: '',
    time: '',            // '' = sin reservar
    durationMins: 30,
    // Una fecha límite precargada que ya pasó no se precarga: el backend la rechaza.
    dueDate: defaultDueDate && defaultDueDate >= today ? defaultDueDate : '',
  }
}

/** 'normal' (hoy) | 'future' (otro día) | 'recurring'. */
export function whenMode(s, today) {
  if (s.recurring) return 'recurring'
  return s.doOn && s.doOn > today ? 'future' : 'normal'
}

export function recurrenceBody(s) {
  return {
    frequency: s.frequency,
    ...(s.frequency === 'weekly' ? { weekdays: s.weekdays } : {}),
    ...(s.frequency === 'monthly' && s.recurDate ? { dayOfMonth: Number(s.recurDate.slice(8, 10)) } : {}),
    ...(s.frequency === 'annual' && s.recurDate ? { dayOfMonth: Number(s.recurDate.slice(8, 10)), month: Number(s.recurDate.slice(5, 7)) } : {}),
    ...(s.endMode === 'custom' && s.endDate ? { endDate: s.endDate } : {}),
  }
}

/** Mensaje del primer problema, o '' si se puede crear. */
export function validateWhen(s, today) {
  const mode = whenMode(s, today)
  if (mode === 'recurring') {
    if (s.frequency === 'weekly' && s.weekdays.length === 0) return 'Elegí al menos un día de la semana.'
    if ((s.frequency === 'monthly' || s.frequency === 'annual') && !s.recurDate) return 'Elegí desde el calendario el día en que se repite.'
    if (s.endMode === 'custom' && !s.endDate) return 'Elegí la fecha de finalización o seleccioná "Nunca".'
    if (s.endMode === 'custom' && s.endDate < today) return 'La fecha de finalización no puede ser anterior a hoy.'
    return ''
  }
  if (s.doOn && s.doOn < today) return 'El día en que la hacés no puede ser anterior a hoy.'
  if (s.dueDate && s.dueDate < today) return 'La fecha límite no puede ser anterior a hoy.'
  if (mode === 'future' && s.dueDate && s.dueDate < s.doOn) return 'La fecha límite no puede ser anterior al día en que la hacés.'
  return ''
}

/** Los campos de POST /tasks que salen de la sección. */
export function whenBody(s, today) {
  const mode = whenMode(s, today)
  const body = {}
  if (s.time) {
    body.scheduledTime = s.time
    body.scheduledDurationMins = s.durationMins
  }
  if (mode === 'future') body.scheduledFor = s.doOn
  if (mode === 'recurring') body.recurrence = recurrenceBody(s)
  if (s.dueDate && mode !== 'recurring') body.dueDate = s.dueDate
  return body
}

/** "hoy" | "mañana" | "mié 23 dic" (con el año si no es el actual). */
export function fmtDay(ymd, today) {
  if (!ymd) return ''
  if (ymd === today) return 'hoy'
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)
  if (ymd === tomorrow) return 'mañana'
  const d = new Date(`${ymd}T12:00:00Z`)
  const label = `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
  return ymd.slice(0, 4) === today.slice(0, 4) ? label : `${label} ${ymd.slice(0, 4)}`
}

export const capitalize = str => (str ? str[0].toUpperCase() + str.slice(1) : str)

/** "10:00 – 11:00" */
export function fmtTimeRange(time, mins) {
  if (!time) return ''
  const [h, m] = time.split(':').map(Number)
  const end = (h * 60 + m + mins) % (24 * 60)
  const pad = n => String(n).padStart(2, '0')
  return `${time} – ${pad(Math.floor(end / 60))}:${pad(end % 60)}`
}

// "el mié 23" / "hoy" / "mañana": para frases como "vence el mié 23".
function onDay(ymd, today) {
  const day = fmtDay(ymd, today)
  return day === 'hoy' || day === 'mañana' ? day : `el ${day}`
}

/**
 * Línea de resumen arriba de los botones, o null si no hay nada fuera de lo normal
 * (tarea para hoy, sin horario ni fecha límite). `recurrenceLabel` es el rótulo de la
 * serie ("Los lunes y miércoles"), que arma el componente.
 */
export function whenSummary(s, today, recurrenceLabel = 'Se repite') {
  const mode = whenMode(s, today)
  const parts = []
  if (mode === 'recurring') parts.push(recurrenceLabel)
  else if (mode === 'future') parts.push(`Aparece ${onDay(s.doOn, today)}`)
  else if (s.time || s.dueDate) parts.push('Para hoy')
  if (s.time) parts.push(`ocupa ${fmtTimeRange(s.time, s.durationMins)} en el Calendario${mode === 'recurring' ? ' cada vez' : ''}`)
  if (s.dueDate && mode !== 'recurring') parts.push(`vence ${onDay(s.dueDate, today)}`)
  return parts.length ? parts.join(' · ') : null
}
