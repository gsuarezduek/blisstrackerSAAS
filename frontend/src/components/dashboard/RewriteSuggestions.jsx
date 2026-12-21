import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { PenLine } from 'lucide-react'
import api from '../../api/client'
import { Icon } from '../ui/Icon'

// Coach GTD: sugerencias para reformular tareas vagas (TaskRewriteSuggestion). Las genera
// el insight diario y quedan atadas a cada tarea: la tarjeta muestra el chip "Reformular"
// y se resuelven en un clic — "Usar este texto" renombra la tarea, "Está bien así" la
// descarta y el coach no la vuelve a marcar. Reemplaza al párrafo alertaGTD que se
// mostraba en el modal de crear tarea y que nadie leía (hablaba de otras tareas, no se
// podía hacer nada con él y se repetía todo el día).

const RewriteContext = createContext(null)

/**
 * Estado de las sugerencias del Dashboard. `reloadKey` cambia cuando se (re)genera el
 * insight, que es lo que crea sugerencias nuevas. `onTaskUpdated` recibe la tarea
 * renombrada para reemplazarla en las listas.
 */
export function useRewriteSuggestions({ enabled = true, reloadKey, onTaskUpdated } = {}) {
  const [suggestions, setSuggestions] = useState([])
  // En una ref: el Dashboard pasa una función nueva en cada render y no queremos que eso
  // cambie el valor del contexto (re-renderizaría todas las tarjetas).
  const onTaskUpdatedRef = useRef(onTaskUpdated)
  onTaskUpdatedRef.current = onTaskUpdated

  useEffect(() => {
    if (!enabled) { setSuggestions([]); return }
    api.get('/tasks/rewrite-suggestions').then(r => setSuggestions(r.data)).catch(() => {})
  }, [enabled, reloadKey])

  const drop = id => setSuggestions(prev => prev.filter(s => s.id !== id))

  const apply = useCallback(async s => {
    const { data } = await api.post(`/tasks/rewrite-suggestions/${s.id}/apply`)
    drop(s.id)
    onTaskUpdatedRef.current?.(data.task)
  }, [])

  const dismiss = useCallback(async s => {
    await api.post(`/tasks/rewrite-suggestions/${s.id}/dismiss`)
    drop(s.id)
  }, [])

  return useMemo(() => ({ suggestions, apply, dismiss }), [suggestions, apply, dismiss])
}

export function RewriteSuggestionsProvider({ value, children }) {
  return <RewriteContext.Provider value={value}>{children}</RewriteContext.Provider>
}

export function useRewriteFor(taskId) {
  const ctx = useContext(RewriteContext)
  const suggestion = ctx?.suggestions.find(s => s.taskId === taskId)
  return suggestion ? { ctx, suggestion } : null
}

export function useRewriteCount() {
  return useContext(RewriteContext)?.suggestions.length ?? 0
}

// La sugerencia con sus dos acciones. Lo usan la tarjeta de la tarea y el insight.
export function RewriteSuggestionPanel({ suggestion, ctx, showOriginal = false }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(fn) {
    setBusy(true)
    setError('')
    try { await fn(suggestion) } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar. Probá de nuevo.')
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 px-3 py-2.5">
      {showOriginal && <p className="text-xs text-gray-500 dark:text-gray-400 line-clamp-2">«{suggestion.original}»</p>}
      <p className="text-xs text-blue-800 dark:text-blue-300">
        <span className="font-medium">{showOriginal ? 'Más concreta: ' : 'El coach sugiere: '}</span>
        {suggestion.suggestion}
      </p>
      <div className="flex items-center gap-2 mt-2">
        <button type="button" disabled={busy} onClick={() => run(ctx.apply)}
          className="text-xs font-medium rounded-md px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60">
          Usar este texto
        </button>
        <button type="button" disabled={busy} onClick={() => run(ctx.dismiss)}
          className="text-xs font-medium rounded-md px-2.5 py-1 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 disabled:opacity-60">
          Está bien así
        </button>
        {error && <span className="text-xs text-red-600 dark:text-red-400">{error}</span>}
      </div>
    </div>
  )
}

// Chip "Reformular" de la tarjeta + su panel. `open`/`onToggle` los maneja la tarjeta para
// poner el chip en la fila de metadatos y el panel debajo.
export function RewriteChip({ open, onToggle }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open}
      className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-300 hover:underline"
      title="El coach sugiere escribirla como una acción concreta">
      <Icon as={PenLine} size={13} />Reformular
    </button>
  )
}

// Lista para el insight del día: las mismas sugerencias, con la tarea original arriba.
export function RewriteInsightList() {
  const ctx = useContext(RewriteContext)
  if (!ctx || ctx.suggestions.length === 0) return null
  const n = ctx.suggestions.length
  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-blue-800 dark:text-blue-300">
        {n === 1 ? 'Una tarea se puede escribir más concreta' : `${n} tareas se pueden escribir más concretas`}
      </p>
      {ctx.suggestions.map(s => <RewriteSuggestionPanel key={s.id} suggestion={s} ctx={ctx} showOriginal />)}
    </div>
  )
}
