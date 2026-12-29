import { useState, useEffect } from 'react'
import api from '../../api/client'
import LoadingSpinner from '../LoadingSpinner'

const MAX_FOLLOWUPS = 5
const MAX_DAY = 90
const MAX_CLOSE_DAY = 180
const CLOSE_GAP_DAYS = 7 // del último seguimiento al cierre
const DEFAULT_CLOSE_DAY = 30

function resultText({ enabled, started, withoutOwner }) {
  if (!enabled) return 'Guardado. Se quitaron los seguimientos pendientes.'
  const parts = ['Guardado.']
  if (started) parts.push(`${started === 1 ? 'Arrancó' : 'Arrancaron'} hoy ${started} ${started === 1 ? 'lead' : 'leads'} que ya ${started === 1 ? 'estaba' : 'estaban'} en Propuesta.`)
  if (withoutOwner) parts.push(`${withoutOwner} ${withoutOwner === 1 ? 'no tiene' : 'no tienen'} responsable: ${withoutOwner === 1 ? 'arranca' : 'arrancan'} cuando le asignes uno.`)
  return parts.join(' ')
}

// Sección "Seguimiento" de Configuración de Ventas (Workspace.salesProposalFollowup).
export default function ConfiguracionSeguimiento() {
  const [loading, setLoading] = useState(true)
  const [enabled, setEnabled] = useState(false)
  const [days, setDays] = useState([])
  const [closes, setCloses] = useState(true)
  const [closeDay, setCloseDay] = useState(String(DEFAULT_CLOSE_DAY))
  const [hasTasksProject, setHasTasksProject] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)

  useEffect(() => {
    api.get('/ventas/proposal-followup')
      .then(({ data }) => {
        setEnabled(data.enabled)
        setDays(data.days.map(String))
        setCloses(data.closeDay !== null)
        if (data.closeDay != null) setCloseDay(String(data.closeDay))
        setHasTasksProject(data.hasTasksProject)
      })
      .catch(err => setError(err.response?.data?.error || 'No se pudo cargar la configuración'))
      .finally(() => setLoading(false))
  }, [])

  const validDays = days.length > 0 && days.every(d => /^\d+$/.test(d) && Number(d) >= 1 && Number(d) <= MAX_DAY)

  const minCloseDay = Math.max(0, ...days.map(Number)) + CLOSE_GAP_DAYS
  const validClose = !closes || (/^\d+$/.test(closeDay) && Number(closeDay) >= minCloseDay && Number(closeDay) <= MAX_CLOSE_DAY)

  async function save() {
    setSaving(true); setError(''); setResult(null)
    try {
      const { data } = await api.put('/ventas/proposal-followup', {
        enabled, days: days.map(Number), closeDay: closes ? Number(closeDay) : null,
      })
      setDays(data.days.map(String))
      setResult(data)
    } catch (err) {
      setError(err.response?.data?.error || 'Error al guardar')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <LoadingSpinner />

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">Seguimiento de propuestas</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Al pasar un lead a Propuesta, se le crea al responsable una próxima acción para volver a contactar al cliente. Al resolverla aparece la siguiente. Si el cliente escribe por WhatsApp, los días se cuentan de nuevo desde ese mensaje. Se corta cuando marcás que respondió o cuando el lead cambia de estado.
        </p>
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
        <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} className="rounded text-primary-600 focus:ring-primary-500" />
        Crear los seguimientos automáticamente
      </label>

      <div>
        <div className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">Días sin respuesta desde que se envió la propuesta</div>
        <div className="flex flex-wrap items-center gap-2">
          {days.map((d, i) => (
            <div key={i} className="flex items-center gap-1">
              <input
                type="number" min={1} max={MAX_DAY} value={d} disabled={!enabled}
                aria-label={`Seguimiento ${i + 1}, en días`}
                onChange={e => setDays(ds => ds.map((x, j) => (j === i ? e.target.value : x)))}
                className="w-20 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:opacity-60"
              />
              {days.length > 1 && (
                <button type="button" disabled={!enabled} onClick={() => setDays(ds => ds.filter((_, j) => j !== i))} aria-label={`Quitar seguimiento ${i + 1}`} className="text-gray-400 hover:text-red-500 text-lg leading-none px-1 disabled:opacity-60">×</button>
              )}
            </div>
          ))}
          {days.length < MAX_FOLLOWUPS && (
            <button type="button" disabled={!enabled} onClick={() => setDays(ds => [...ds, ''])} className="text-xs font-medium text-primary-600 hover:text-primary-700 disabled:opacity-60">+ Agregar</button>
          )}
        </div>
      </div>

      <div>
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
          <input type="checkbox" checked={closes} disabled={!enabled} onChange={e => setCloses(e.target.checked)} className="rounded text-primary-600 focus:ring-primary-500 disabled:opacity-60" />
          Cerrar solos los leads que no responden
        </label>
        {closes && (
          <div className="mt-2 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            A los
            <input
              type="number" min={minCloseDay} max={MAX_CLOSE_DAY} value={closeDay} disabled={!enabled}
              aria-label="Cierre automático, en días"
              onChange={e => setCloseDay(e.target.value)}
              className="w-20 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:opacity-60"
            />
            días sin respuesta
          </div>
        )}
        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
          Pasan a Perdido con el motivo "Sin respuesta" y se archivan. Tres días antes le avisamos al responsable, que puede darles más tiempo. No se cierran si quedó un seguimiento sin hacer o si hay una próxima acción para más adelante.
        </p>
        {enabled && validDays && !validClose && (
          <p className="mt-1 text-xs text-red-600 dark:text-red-400">El cierre va entre el día {minCloseDay} y el {MAX_CLOSE_DAY}: al menos {CLOSE_GAP_DAYS} días después del último seguimiento.</p>
        )}
      </div>

      {enabled && !hasTasksProject && (
        <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2">
          No hay un proyecto para las tareas de Ventas: los seguimientos van a estar en el lead, el calendario y el mail diario, pero no como tarea en el Dashboard. Se elige en General.
        </p>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button onClick={save} disabled={saving || !validDays || !validClose} className="bg-primary-600 hover:bg-primary-700 disabled:opacity-60 text-white font-semibold rounded-xl px-5 py-2.5 text-sm">{saving ? 'Guardando...' : 'Guardar'}</button>
        {result && <span className="text-sm text-green-600 dark:text-green-400">{resultText(result)}</span>}
      </div>
    </div>
  )
}
