import { useState, useEffect } from 'react'
import { X } from 'lucide-react'
import api from '../../api/client'
import { Icon } from '../ui/Icon'
import { useWorkspace } from '../../context/WorkspaceContext'
import { fmtUsd } from './WhatsappBotModelPanel'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

// Pestaña "Horario y reglas" del bot de WhatsApp: cuándo atiende, qué hace
// cuando responde una persona y cuánto puede gastar por mes. Todo es estado
// del formulario: se guarda con "Guardar", como el resto de la config. La
// validación de verdad la hace el backend (services/whatsappBotRules.service.js).

// Lunes primero; `day` es el de Date#getDay (0 = domingo), igual que el backend.
export const WEEK = [
  { day: 1, label: 'Lunes' }, { day: 2, label: 'Martes' }, { day: 3, label: 'Miércoles' },
  { day: 4, label: 'Jueves' }, { day: 5, label: 'Viernes' }, { day: 6, label: 'Sábado' }, { day: 0, label: 'Domingo' },
]
const MAX_RANGES_PER_DAY = 4
const DEFAULT_RANGE = { from: '09:00', to: '18:00' }

/** Horario de arranque al pasar a "solo en horario": lunes a viernes de 9 a 18. */
export function defaultSchedule() {
  return [1, 2, 3, 4, 5].map(day => ({ day, ...DEFAULT_RANGE }))
}

/** Primera franja con la hora de inicio igual o posterior a la de cierre, o null. */
export function invalidRange(schedule) {
  return schedule.find(r => !r.from || !r.to || r.from >= r.to) || null
}

function TimeInput({ value, onChange, label }) {
  return (
    <input
      type="time"
      value={value}
      onChange={e => onChange(e.target.value)}
      aria-label={label}
      className="px-2 py-1 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
    />
  )
}

function ScheduleEditor({ schedule, onChange }) {
  function rangesOf(day) {
    return schedule.map((r, index) => ({ ...r, index })).filter(r => r.day === day)
  }
  function toggleDay(day, open) {
    onChange(open ? [...schedule, { day, ...DEFAULT_RANGE }] : schedule.filter(r => r.day !== day))
  }
  function update(index, field, value) {
    onChange(schedule.map((r, i) => (i === index ? { ...r, [field]: value } : r)))
  }
  function remove(index) {
    onChange(schedule.filter((_, i) => i !== index))
  }
  function addRange(day) {
    const last = rangesOf(day).at(-1)
    onChange([...schedule, { day, from: last?.to && last.to < '23:00' ? last.to : '09:00', to: '23:59' }])
  }

  return (
    <div className="space-y-1.5">
      {WEEK.map(({ day, label }) => {
        const ranges = rangesOf(day)
        const open = ranges.length > 0
        return (
          <div key={day} className="flex items-start gap-3 py-1">
            <label className="flex items-center gap-2 w-28 pt-1 shrink-0 cursor-pointer">
              <input type="checkbox" checked={open} onChange={e => toggleDay(day, e.target.checked)} className="w-4 h-4 rounded" />
              <span className="text-sm text-gray-700 dark:text-gray-300">{label}</span>
            </label>
            {!open ? (
              <span className="text-sm text-gray-400 dark:text-gray-500 pt-1">Cerrado</span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {ranges.map(r => (
                  <span key={r.index} className="inline-flex items-center gap-1">
                    <TimeInput value={r.from} onChange={v => update(r.index, 'from', v)} label={`${label}: desde`} />
                    <span className="text-xs text-gray-400">a</span>
                    <TimeInput value={r.to} onChange={v => update(r.index, 'to', v)} label={`${label}: hasta`} />
                    <button
                      type="button"
                      onClick={() => remove(r.index)}
                      title="Quitar franja"
                      aria-label={`Quitar franja del ${label.toLowerCase()}`}
                      className="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:text-red-500"
                    >
                      <Icon as={X} size={14} />
                    </button>
                  </span>
                ))}
                {ranges.length < MAX_RANGES_PER_DAY && (
                  <button type="button" onClick={() => addRange(day)} className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline">
                    + franja
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default function WhatsappBotRulesPanel({
  scheduleMode, setScheduleMode, schedule, setSchedule, outOfHoursMessage, setOutOfHoursMessage,
  stopOnHumanReply, setStopOnHumanReply, monthlyCostCapUsd, setMonthlyCostCapUsd,
}) {
  const { basePath } = useWhatsappScope()
  const timezone = useWorkspace()?.workspace?.timezone || 'America/Argentina/Buenos_Aires'
  const [spent, setSpent] = useState(null)

  // Lo gastado en el mes, para poner el tope en contexto. Carga de fondo: si
  // falla, el campo sigue funcionando sin el dato.
  useEffect(() => {
    api.get(`${basePath}/bot/usage`)
      .then(({ data }) => setSpent(data?.ai?.cost?.total ?? null))
      .catch(() => {})
  }, [])

  function chooseMode(mode) {
    setScheduleMode(mode)
    if (mode === 'hours' && schedule.length === 0) setSchedule(defaultSchedule())
  }

  const bad = scheduleMode === 'hours' ? invalidRange(schedule) : null

  return (
    <div className="space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-2">Cuándo responde</h3>
        <div className="flex flex-col gap-1.5 mb-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="bot-schedule-mode" checked={scheduleMode !== 'hours'} onChange={() => chooseMode('always')} />
            <span className="text-sm text-gray-700 dark:text-gray-300">Siempre</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="bot-schedule-mode" checked={scheduleMode === 'hours'} onChange={() => chooseMode('hours')} />
            <span className="text-sm text-gray-700 dark:text-gray-300">Solo en horario de atención</span>
          </label>
        </div>

        {scheduleMode === 'hours' && (
          <div className="space-y-4">
            <div>
              <ScheduleEditor schedule={schedule} onChange={setSchedule} />
              <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">Horario de {timezone}, la zona horaria del workspace.</p>
              {schedule.length === 0 && <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Marcá al menos un día para poder guardar.</p>}
              {bad && <p className="text-xs text-red-600 dark:text-red-400 mt-1">En cada franja, la hora de inicio tiene que ser anterior a la de cierre.</p>}
            </div>
            <div>
              <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Mensaje fuera de horario (opcional)</span>
              <textarea
                value={outOfHoursMessage}
                onChange={e => setOutOfHoursMessage(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="Gracias por escribirnos. Te respondemos el lunes desde las 9."
                className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
              />
              <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                Fuera de horario el bot no responde con IA: manda este mensaje (como mucho una vez cada 12 h por conversación) y
                contesta apenas abren, si la ventana de 24 h de WhatsApp sigue abierta y nadie del equipo contestó antes.
              </p>
            </div>
          </div>
        )}
      </section>

      <section>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-2">Cuando responde una persona</h3>
        <label className="flex items-start gap-2 cursor-pointer">
          <input type="checkbox" checked={stopOnHumanReply} onChange={e => setStopOnHumanReply(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
          <span className="text-sm text-gray-700 dark:text-gray-300">
            El bot se retira de la conversación
            <span className="block text-xs text-gray-400 dark:text-gray-500">
              Si alguien del equipo responde, desde acá o desde el celular, el bot deja de atender esa conversación hasta que se la
              devuelvan con «La atiende el bot». Las automatizaciones no cuentan.
            </span>
          </span>
        </label>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-2">Tope mensual de gasto</h3>
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-500 dark:text-gray-400">USD</span>
          <input
            type="number"
            min={0}
            step="any"
            value={monthlyCostCapUsd}
            onChange={e => setMonthlyCostCapUsd(e.target.value)}
            placeholder="Sin tope"
            aria-label="Tope mensual en USD"
            className="w-32 px-3 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
          />
          {spent != null && <span className="text-xs text-gray-500 dark:text-gray-400">Este mes: {fmtUsd(spent)}</span>}
        </div>
        <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
          Suma lo que gasta el bot en IA: respuestas, pruebas y resumen de documentos. Al llegar, el bot deja de responder hasta el
          mes que viene (los mensajes quedan para el equipo) y se avisa una vez. No incluye lo que cobra Meta. Vacío = sin tope.
        </p>
      </section>
    </div>
  )
}
