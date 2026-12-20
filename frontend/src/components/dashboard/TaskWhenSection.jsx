import { useState } from 'react'
import { CalendarDays, Clock, AlarmClock, Repeat, ChevronDown } from 'lucide-react'
import { Icon } from '../ui/Icon'
import HowToButton from '../HowToButton'
import DueDatePicker from './DueDatePicker'
import useWorkspaceToday from '../../hooks/useWorkspaceToday'
import { recurrenceRuleLabel } from '../../pages/DashboardParts'
import {
  initialWhen, whenMode, validateWhen, whenBody, whenSummary, recurrenceBody,
  fmtDay, fmtTimeRange, capitalize, TIME_OPTIONS, DURATION_OPTIONS,
} from '../../lib/taskWhen'

const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const WEEKDAY_BUTTONS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
const FREQUENCIES = [['daily', 'Diaria'], ['weekly', 'Semanal'], ['monthly', 'Mensual'], ['annual', 'Anual']]

const chipClass = on => `text-xs font-medium px-2.5 py-1 rounded-full border transition-colors inline-flex items-center gap-1 ${on
  ? 'bg-primary-600 border-primary-600 text-white'
  : 'border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-primary-400'}`
const selectClass = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:opacity-50'
const hintClass = 'text-[11px] text-gray-500 dark:text-gray-400 leading-snug'

/**
 * Estado de la sección "Cuándo" (lógica en lib/taskWhen.js). Lo crea el modal que la
 * muestra — AddTaskModal o el CreateTaskModal de Marketing —, que antes de crear llama
 * a `validate()` y suma `body()` al POST /tasks.
 */
export function useTaskWhen({ defaultDueDate } = {}) {
  const today = useWorkspaceToday()
  const [state, setState] = useState(() => initialWhen(today, defaultDueDate))
  const set = patch => setState(prev => ({ ...prev, ...patch }))
  const mode = whenMode(state, today)
  const recurrenceLabel = recurrenceRuleLabel(recurrenceBody(state))
  return {
    state, set, today, mode, recurrenceLabel,
    validate: () => validateWhen(state, today),
    body: () => whenBody(state, today),
    summary: whenSummary(state, today, recurrenceLabel),
    // Rótulo del botón principal: el de la tarea para hoy, "Programar para el mié 23"
    // o "Crear tarea recurrente".
    actionLabel: normalLabel => {
      if (mode === 'recurring') return 'Crear tarea recurrente'
      if (mode === 'future') {
        const day = fmtDay(state.doOn, today)
        return `Programar para ${day === 'mañana' ? day : `el ${day}`}`
      }
      return normalLabel
    },
  }
}

// Una fila de la sección: cerrada muestra su valor; abierta, su editor debajo.
function Row({ icon, label, value, isSet, open, onToggle, disabled, first, children }) {
  return (
    <div className={first ? '' : 'border-t border-gray-100 dark:border-gray-700'}>
      <button
        type="button"
        onClick={onToggle}
        disabled={disabled}
        aria-expanded={disabled ? undefined : open}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-left text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40 disabled:hover:bg-transparent disabled:cursor-default transition-colors"
      >
        <Icon as={icon} size={16} className="text-gray-500 dark:text-gray-400" />
        <span className={disabled ? 'text-gray-500 dark:text-gray-400' : ''}>{label}</span>
        <span className={`ml-auto text-[13px] text-right ${isSet ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-500 dark:text-gray-400'}`}>{value}</span>
        {!disabled && <Icon as={ChevronDown} size={16} className={`text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />}
      </button>
      {open && !disabled && <div className="pl-9 pr-3 pb-3 space-y-2">{children}</div>}
    </div>
  )
}

export default function TaskWhenSection({ when }) {
  const { state: s, set, today, mode, recurrenceLabel } = when
  // Las filas se abren de a una: abrir una cierra la que estaba abierta.
  const [open, setOpen] = useState(null) // null | 'do' | 'time' | 'due'
  const toggle = key => setOpen(o => (o === key ? null : key))

  const toggleWeekday = d => set({ weekdays: s.weekdays.includes(d) ? s.weekdays.filter(x => x !== d) : [...s.weekdays, d].sort((a, b) => a - b) })

  const doValue = mode === 'recurring' ? recurrenceLabel : capitalize(fmtDay(s.doOn, today))
  const timeDay = mode === 'recurring' ? 'cada vez que se repite' : mode === 'future' ? `el ${fmtDay(s.doOn, today)}` : 'hoy'

  return (
    <div>
      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Cuándo</span>
      <div className="border border-gray-200 dark:border-gray-600 rounded-xl overflow-hidden">
        <Row first icon={CalendarDays} label="La hago" value={doValue} isSet={mode !== 'normal'}
          open={open === 'do'} onToggle={() => toggle('do')}>
          <DueDatePicker
            value={s.recurring ? '' : s.doOn}
            onChange={v => set({ doOn: v || today, recurring: false })}
            today={today}
            clearable={false}
            ariaLabel="Día en que la hacés"
          >
            <button type="button" aria-pressed={s.recurring} onClick={() => set({ recurring: !s.recurring })} className={chipClass(s.recurring)}>
              <Icon as={Repeat} size={12} />Se repite
            </button>
          </DueDatePicker>

          {mode === 'future' && <p className={hintClass}>Hasta ese día no aparece en el Dashboard: mientras tanto está en la pestaña Programadas.</p>}

          {s.recurring && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center gap-1.5">
                {FREQUENCIES.map(([val, lbl]) => (
                  <button key={val} type="button" aria-pressed={s.frequency === val} onClick={() => set({ frequency: val })} className={chipClass(s.frequency === val)}>{lbl}</button>
                ))}
                <HowToButton topic="tarea.recurrente" className="ml-auto" />
              </div>

              {s.frequency === 'weekly' && (
                <div className="flex gap-1" role="group" aria-label="Días de la semana">
                  {WEEKDAY_BUTTONS.map((lbl, idx) => (
                    <button key={idx} type="button" aria-pressed={s.weekdays.includes(idx)} onClick={() => toggleWeekday(idx)}
                      className={`flex-1 rounded-md py-1 text-[11px] font-medium border transition-colors ${s.weekdays.includes(idx)
                        ? 'bg-primary-600 border-primary-600 text-white'
                        : 'bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300'}`}>
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {(s.frequency === 'monthly' || s.frequency === 'annual') && (
                <div>
                  <input type="date" value={s.recurDate} onChange={e => set({ recurDate: e.target.value })}
                    aria-label={s.frequency === 'monthly' ? 'Día del mes en que aparece' : 'Fecha en que aparece'}
                    className={`w-full ${selectClass}`} />
                  {s.recurDate && (
                    <p className={`${hintClass} mt-1`}>
                      {s.frequency === 'monthly'
                        ? `Se repite el día ${Number(s.recurDate.slice(8, 10))} de cada mes.`
                        : `Se repite cada año el ${Number(s.recurDate.slice(8, 10))} de ${MONTH_NAMES[Number(s.recurDate.slice(5, 7)) - 1]}.`}
                      {s.frequency === 'monthly' && Number(s.recurDate.slice(8, 10)) > 28 && ' En meses más cortos se ajusta al último día.'}
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-600 dark:text-gray-300">Termina</span>
                <select value={s.endMode} onChange={e => set({ endMode: e.target.value })} aria-label="Fecha de finalización" className={selectClass}>
                  <option value="never">Nunca</option>
                  <option value="custom">Personalizada</option>
                </select>
                {s.endMode === 'custom' && (
                  <input type="date" min={today} value={s.endDate} onChange={e => set({ endDate: e.target.value })}
                    aria-label="Termina el" className={`flex-1 ${selectClass}`} />
                )}
              </div>
            </div>
          )}
        </Row>

        <Row icon={Clock} label="Horario en el Calendario" value={s.time ? fmtTimeRange(s.time, s.durationMins) : 'Sin reservar'} isSet={!!s.time}
          open={open === 'time'} onToggle={() => toggle('time')}>
          <div className="flex items-center gap-2">
            <select value={s.time} onChange={e => set({ time: e.target.value })} aria-label="Hora" className={`flex-1 ${selectClass}`}>
              <option value="">Elegí la hora…</option>
              {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={s.durationMins} onChange={e => set({ durationMins: Number(e.target.value) })} disabled={!s.time} aria-label="Duración" className={selectClass}>
              {DURATION_OPTIONS.map(d => <option key={d} value={d}>{d < 60 ? `${d} min` : `${d / 60} h`.replace('.5 h', ' h 30')}</option>)}
            </select>
            {s.time && (
              <button type="button" onClick={() => set({ time: '' })} className="text-xs text-gray-400 hover:text-red-500 dark:hover:text-red-400 px-1">Quitar</button>
            )}
          </div>
          <p className={hintClass}>
            Bloquea esa franja <span className="font-medium text-gray-700 dark:text-gray-300">{timeDay}</span> en el Calendario de quien la hace, sin esperar a que la inicie — así nadie le agenda una reunión encima.
          </p>
        </Row>

        <Row icon={AlarmClock} label="Fecha límite"
          value={mode === 'recurring' ? 'No aplica a una recurrente' : s.dueDate ? capitalize(fmtDay(s.dueDate, today)) : 'Sin fecha límite'}
          isSet={mode !== 'recurring' && !!s.dueDate}
          disabled={mode === 'recurring'}
          open={open === 'due'} onToggle={() => toggle('due')}>
          <DueDatePicker value={s.dueDate} onChange={v => set({ dueDate: v })} today={today}
            min={mode === 'future' ? s.doOn : today} />
          <p className={hintClass}>
            Solo si hay una fecha real: una entrega al cliente, una publicación, un plazo acordado. Te avisamos cuando se acerque.
          </p>
        </Row>
      </div>
    </div>
  )
}
