import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import api from '../api/client'
import { useAuth } from '../context/AuthContext'
import { isWorkspaceSubdomain } from '../utils/domain'
import { fmtMins } from '../utils/format'
import { Icon } from './ui/Icon'

// "Ahora no" vale para esta pestaña: la próxima vez que entre, vuelve a preguntar.
const SKIP_KEY = 'sessionReviewSkipped'

function skippedIds() {
  try { return JSON.parse(sessionStorage.getItem(SKIP_KEY) || '[]') } catch { return [] }
}

function fmtWhen(iso) {
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

/**
 * Aviso de sesión que quedó corriendo: si una tarea quedó en curso hasta que el
 * sistema la pausó a medianoche (o más de 10 h seguidas), al entrar se le pregunta
 * a la persona cuánto trabajó de verdad y se corrige esa sesión. Montado una sola
 * vez en App.jsx. Backend: controllers/tasks/sessionReview.controller.js.
 */
export default function ForgottenSessionReview() {
  const { user } = useAuth()
  const enabled = !!user && isWorkspaceSubdomain()
  const [queue, setQueue] = useState([])
  const [hours, setHours] = useState('')
  const [mins, setMins] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    api.get('/tasks/sessions/review')
      .then(({ data }) => {
        if (cancelled) return
        const skipped = skippedIds()
        setQueue((data || []).filter(s => !skipped.includes(s.id)))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [enabled, user?.id])

  const current = queue[0]
  if (!enabled || !current) return null

  function next() {
    setQueue(q => q.slice(1))
    setHours(''); setMins(''); setError('')
  }

  async function send(body) {
    setSaving(true); setError('')
    try {
      await api.patch(`/tasks/sessions/${current.id}/review`, body)
      window.dispatchEvent(new CustomEvent('bliss:session-reviewed', { detail: { taskId: current.task.id } }))
      next()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar. Probá de nuevo.')
    } finally { setSaving(false) }
  }

  function save(e) {
    e.preventDefault()
    const total = (Number(hours) || 0) * 60 + (Number(mins) || 0)
    if (hours === '' && mins === '') return setError('Anotá cuánto trabajaste.')
    if (!Number.isInteger(total) || total < 0) return setError('Usá horas y minutos enteros.')
    if (total > current.minutes) return setError(`No puede ser más que ${fmtMins(current.minutes)}, lo que estuvo corriendo.`)
    send({ minutes: total })
  }

  function skip() {
    sessionStorage.setItem(SKIP_KEY, JSON.stringify([...skippedIds(), current.id]))
    next()
  }

  const pending = queue.length

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
      <form onSubmit={save} className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full p-6" role="dialog" aria-labelledby="session-review-title">
        <div className="text-center mb-4">
          <div className="mb-3"><Icon as={Clock} size={32} className="inline-block text-primary-500" /></div>
          <h2 id="session-review-title" className="text-lg font-bold text-gray-900 dark:text-white">
            Una tarea quedó corriendo
          </h2>
          <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mt-2 line-clamp-2">
            "{current.task.description}"{current.task.project ? ` · ${current.task.project.name}` : ''}
          </p>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
            Estuvo en curso desde el {fmtWhen(current.startedAt)} hasta el {fmtWhen(current.endedAt)}
            {' '}({fmtMins(current.minutes)}){current.autoClosed ? ', y la pausó el sistema a medianoche' : ''}.
            ¿Cuánto trabajaste de verdad?
          </p>
          {current.minutes > current.countedMinutes && (
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
              Si no lo anotás, cuenta como {fmtMins(current.countedMinutes)}.
            </p>
          )}
        </div>

        <div className="flex items-center justify-center gap-2 mb-2">
          <label className="flex items-center gap-1 text-sm text-gray-600 dark:text-gray-300">
            <input type="number" min="0" inputMode="numeric" value={hours} onChange={e => setHours(e.target.value)}
              aria-label="Horas" className="w-16 rounded-lg border border-gray-300 dark:border-gray-600 dark:bg-gray-700 px-2 py-1.5 text-center" />
            h
          </label>
          <label className="flex items-center gap-1 text-sm text-gray-600 dark:text-gray-300">
            <input type="number" min="0" max="59" inputMode="numeric" value={mins} onChange={e => setMins(e.target.value)}
              aria-label="Minutos" className="w-16 rounded-lg border border-gray-300 dark:border-gray-600 dark:bg-gray-700 px-2 py-1.5 text-center" />
            min
          </label>
        </div>
        {error && <p className="text-sm text-red-600 dark:text-red-400 text-center mb-2">{error}</p>}

        <div className="flex flex-col gap-2 mt-3">
          <button type="submit" disabled={saving}
            className="w-full bg-primary-600 hover:bg-primary-700 disabled:opacity-60 text-white font-semibold rounded-xl py-3 transition-colors">
            Guardar
          </button>
          <button type="button" disabled={saving} onClick={() => send({ keep: true })}
            className="w-full border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 font-medium rounded-xl py-2.5 transition-colors">
            Estuvo bien así
          </button>
          <button type="button" disabled={saving} onClick={skip}
            className="w-full text-sm text-gray-500 dark:text-gray-400 hover:underline py-1">
            Ahora no{pending > 1 ? ` (quedan ${pending - 1} más)` : ''}
          </button>
        </div>
      </form>
    </div>
  )
}
