import { useState, useEffect, useRef, useCallback } from 'react'
import api from '../../../api/client'
import { Check, X, Trash2 } from 'lucide-react'
import { Icon } from '../../ui/Icon'
import LoadingSpinner from '../../LoadingSpinner'
import { COMPONENTS_META, scoreColor, scoreLabel, SEVERITY_COLORS, SEVERITY_LABELS } from './geoHelpers'

// GEO de un competidor (GeoCompetitorAudit): el mismo diagnóstico sobre el sitio de un
// competidor y la comparación con el del proyecto. El score propio es el del último
// diagnóstico completado al momento de comparar; las señales de los dos sitios se leen
// en la misma corrida. Ver "GEO de un competidor" en docs/claude/marketing-geo-seo.md.

const OTHER = 'other'

const fmtDate = d => new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })

function Delta({ value }) {
  if (value == null || value === 0) return <span className="text-gray-400">—</span>
  // Delta = competidor − propio: positivo es que el competidor va adelante.
  const ahead = value > 0
  return (
    <span className={ahead ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}>
      {ahead ? `+${value}` : value}
    </span>
  )
}

function SignalValue({ row, side }) {
  const v = row[side]
  if (row.kind === 'count') return <span className="tabular-nums">{v ?? '—'}</span>
  if (v == null) return <span className="text-gray-400">—</span>
  const detail = row[`${side === 'own' ? 'own' : 'competitor'}Detail`]
  return (
    <span className="inline-flex items-center gap-1">
      <Icon as={v ? Check : X} size={15} className={v ? 'text-green-500' : 'text-red-500'} />
      {!v && detail?.length > 0 && <span className="text-xs text-gray-500 dark:text-gray-400">{detail.join(', ')}</span>}
    </span>
  )
}

function SchemaChips({ label, types, tone }) {
  if (!types?.length) return null
  return (
    <div>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{label}</p>
      <div className="flex flex-wrap gap-1">
        {types.map(t => <span key={t} className={`px-2 py-0.5 rounded-full text-xs ${tone}`}>{t}</span>)}
      </div>
    </div>
  )
}

function ComparisonResult({ audit, onCreateTask }) {
  const { comparison, ownAudit } = audit
  const { scores, signals } = comparison
  const [showWeak, setShowWeak] = useState(false)
  const metaByKey = Object.fromEntries(COMPONENTS_META.map(m => [m.key, m]))
  const ordered = [...signals.rows].sort((a, b) => {
    const rank = r => (r.advantage === 'competitor' ? 0 : r.advantage === 'own' ? 1 : 2) + (r.minor ? 0.5 : 0)
    return rank(a) - rank(b)
  })

  return (
    <div className="space-y-5 mt-4">
      {/* Score lado a lado */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-gray-50 dark:bg-gray-700/50 p-4">
          <p className="text-xs text-gray-500 dark:text-gray-400">Tu sitio</p>
          {scores.score.own != null ? (
            <>
              <p className={`text-3xl font-bold ${scoreColor(scores.score.own)}`}>{scores.score.own}</p>
              <p className="text-xs text-gray-400">{scoreLabel(scores.score.own)} · diagnóstico del {fmtDate(ownAudit.createdAt)}</p>
            </>
          ) : (
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Sin diagnóstico propio todavía: corré "Analizar" arriba para comparar el score.</p>
          )}
        </div>
        <div className="rounded-xl bg-gray-50 dark:bg-gray-700/50 p-4">
          <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{audit.competitorName}</p>
          <p className={`text-3xl font-bold ${scoreColor(scores.score.competitor)}`}>{scores.score.competitor}</p>
          <p className="text-xs text-gray-400">{scoreLabel(scores.score.competitor)} · {fmtDate(audit.createdAt)}</p>
        </div>
      </div>

      {/* Componentes */}
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-gray-500 dark:text-gray-400 text-left">
            <th className="font-medium py-1">Componente</th>
            <th className="font-medium py-1 text-right">Tu sitio</th>
            <th className="font-medium py-1 text-right">Competidor</th>
            <th className="font-medium py-1 text-right w-16">Dif.</th>
          </tr>
        </thead>
        <tbody>
          {scores.components.map(c => (
            <tr key={c.key} className="border-t border-gray-100 dark:border-gray-700">
              <td className="py-1.5 text-gray-700 dark:text-gray-300">{metaByKey[c.key]?.label ?? c.key}</td>
              <td className={`py-1.5 text-right tabular-nums ${scoreColor(c.own)}`}>{c.own ?? '—'}</td>
              <td className={`py-1.5 text-right tabular-nums ${scoreColor(c.competitor)}`}>{c.competitor ?? '—'}</td>
              <td className="py-1.5 text-right tabular-nums"><Delta value={c.delta} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Señales */}
      <div>
        <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Qué tiene cada uno</h4>
        {!audit.ownSiteRead ? (
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">No se pudo leer tu sitio en esta corrida, así que no hay señales para comparar. Probá de nuevo más tarde.</p>
        ) : (
          <>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              {signals.summary.competitorAhead === 0
                ? 'El competidor no tiene ninguna señal que a tu sitio le falte.'
                : `El competidor va adelante en ${signals.summary.competitorAhead} ${signals.summary.competitorAhead === 1 ? 'señal' : 'señales'}`}
              {signals.summary.ownAhead > 0 && ` · tu sitio, en ${signals.summary.ownAhead}`}
              {comparison.pagesCrawled.own != null && ` · páginas leídas: ${comparison.pagesCrawled.own} tuyas y ${comparison.pagesCrawled.competitor} del competidor`}
            </p>
            <table className="w-full text-sm mt-2" data-testid="competitor-signals">
              <thead>
                <tr className="text-xs text-gray-500 dark:text-gray-400 text-left">
                  <th className="font-medium py-1">Señal</th>
                  <th className="font-medium py-1">Tu sitio</th>
                  <th className="font-medium py-1">Competidor</th>
                  <th className="py-1" />
                </tr>
              </thead>
              <tbody>
                {ordered.map(r => (
                  <tr key={r.key} className={`border-t border-gray-100 dark:border-gray-700 ${r.advantage === 'competitor' ? 'bg-red-50/60 dark:bg-red-900/10' : ''}`}>
                    <td className="py-1.5 pr-2 text-gray-700 dark:text-gray-300">
                      {r.label}{r.minor && <span className="text-xs text-gray-400"> · menor</span>}
                    </td>
                    <td className="py-1.5 pr-2"><SignalValue row={r} side="own" /></td>
                    <td className="py-1.5 pr-2"><SignalValue row={r} side="competitor" /></td>
                    <td className="py-1.5 text-right">
                      {r.task && (
                        <button type="button" onClick={() => onCreateTask(r.task)}
                          className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline whitespace-nowrap">
                          + tarea
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      {/* Tipos de schema */}
      {signals.schemaTypes && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Datos estructurados (schema)</h4>
          <SchemaChips label="Solo el competidor" types={signals.schemaTypes.onlyCompetitor} tone="bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" />
          <SchemaChips label="Solo tu sitio" types={signals.schemaTypes.onlyOwn} tone="bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400" />
          <SchemaChips label="Los dos" types={signals.schemaTypes.both} tone="bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300" />
        </div>
      )}

      {/* Dónde está flojo el competidor */}
      {audit.findings?.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowWeak(v => !v)}
            className="text-sm font-semibold text-gray-800 dark:text-gray-200 hover:underline">
            {showWeak ? 'Ocultar' : 'Ver'} dónde está flojo el competidor ({audit.findings.length})
          </button>
          {showWeak && (
            <ul className="mt-2 space-y-2">
              {audit.findings.map((f, i) => (
                <li key={i} className="text-sm">
                  <span className={`px-1.5 py-0.5 rounded text-xs mr-1.5 ${SEVERITY_COLORS[f.severity] ?? ''}`}>{SEVERITY_LABELS[f.severity] ?? f.severity}</span>
                  <span className="font-medium text-gray-700 dark:text-gray-300">{f.title}</span>
                  {f.description && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{f.description}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <p className="text-xs text-gray-400 dark:text-gray-500">
        Las señales salen del HTML, el robots.txt y el sitemap de los dos sitios (sin JavaScript, home y hasta 4 páginas más). El score es la lectura de la IA con la misma metodología para los dos.
      </p>
    </div>
  )
}

export default function CompetitorCompare({ projectId, onCreateTask }) {
  const [competitors, setCompetitors] = useState([])
  const [audits, setAudits] = useState([])
  const [choice, setChoice] = useState(OTHER)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [active, setActive] = useState(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const pollRef = useRef(null)

  const base = `/marketing/projects/${projectId}/geo/competitor-audits`
  const running = active && (active.status === 'pending' || active.status === 'running')

  const stopPolling = () => { clearInterval(pollRef.current); pollRef.current = null }

  const loadList = useCallback(() => api.get(base).then(r => { setAudits(r.data); return r.data }).catch(() => []), [base])

  const open = useCallback(async id => {
    stopPolling()
    try {
      const { data } = await api.get(`${base}/${id}`)
      setActive(data)
      if (data.status === 'pending' || data.status === 'running') {
        pollRef.current = setInterval(async () => {
          try {
            const { data: next } = await api.get(`${base}/${id}`)
            setActive(next)
            if (next.status !== 'pending' && next.status !== 'running') { stopPolling(); loadList() }
          } catch { stopPolling() }
        }, 3000)
      }
    } catch { setActive(null) }
  }, [base, loadList])

  useEffect(() => {
    setActive(null); setError(''); setUrl(''); setName('')
    api.get(`/marketing/projects/${projectId}/visibility/competitors`)
      .then(r => {
        const withDomain = (r.data ?? []).filter(c => c.domain)
        setCompetitors(withDomain)
        setChoice(withDomain.length ? String(withDomain[0].id) : OTHER)
      })
      .catch(() => { setCompetitors([]); setChoice(OTHER) })
    loadList().then(list => {
      const last = list.find(a => a.status === 'completed' || a.status === 'pending' || a.status === 'running')
      if (last) open(last.id)
    })
    return stopPolling
  }, [projectId, loadList, open])

  async function run() {
    setError('')
    const body = choice === OTHER ? { url: url.trim(), name: name.trim() || undefined } : { competitorId: Number(choice) }
    if (choice === OTHER && !body.url) { setError('Pegá la URL del sitio del competidor.'); return }
    setStarting(true)
    try {
      const { data } = await api.post(base, body)
      await loadList()
      open(data.auditId)
    } catch (err) {
      const d = err.response?.data
      setError(d?.error || 'No se pudo iniciar la comparación')
      if (err.response?.status === 409 && d?.auditId) open(d.auditId)
    } finally { setStarting(false) }
  }

  async function remove(id) {
    if (!window.confirm('¿Borrar esta comparación?')) return
    try {
      await api.delete(`${base}/${id}`)
      if (active?.id === id) { stopPolling(); setActive(null) }
      loadList()
    } catch (err) { alert(err.response?.data?.error || 'No se pudo borrar') }
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-5" data-testid="competitor-compare">
      <h3 className="text-base font-semibold text-gray-900 dark:text-white">Comparar con un competidor</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
        Corre el mismo diagnóstico sobre el sitio de un competidor y te muestra qué tiene él que a tu sitio le falta. Usa presupuesto de IA, como un diagnóstico.
      </p>

      <div className="flex flex-wrap items-end gap-2 mt-3">
        {competitors.length > 0 && (
          <select value={choice} onChange={e => setChoice(e.target.value)} aria-label="Competidor"
            className="border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm">
            {competitors.map(c => <option key={c.id} value={String(c.id)}>{c.name} · {c.domain}</option>)}
            <option value={OTHER}>Otra URL…</option>
          </select>
        )}
        {choice === OTHER && (
          <>
            <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://competidor.com"
              onKeyDown={e => { if (e.key === 'Enter') run() }}
              className="flex-1 min-w-[12rem] border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm" />
            <input value={name} onChange={e => setName(e.target.value)} placeholder="Nombre (opcional)" maxLength={80}
              className="w-40 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm" />
          </>
        )}
        <button type="button" onClick={run} disabled={starting || running}
          className="px-4 py-1.5 rounded-xl text-sm font-medium bg-primary-600 hover:bg-primary-700 text-white disabled:opacity-50">
          {starting ? 'Iniciando…' : 'Comparar'}
        </button>
      </div>
      {competitors.length === 0 && (
        <p className="text-xs text-gray-400 mt-1.5">Tip: los competidores que cargues en Visibilidad IA (con su dominio) aparecen acá para elegirlos directo.</p>
      )}

      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {audits.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-4">
          {audits.map(a => (
            <span key={a.id} className={`group inline-flex items-center gap-1 rounded-full border text-xs pl-2.5 pr-1 py-0.5 ${
              active?.id === a.id ? 'border-primary-400 bg-primary-50 dark:bg-primary-900/20' : 'border-gray-200 dark:border-gray-600'}`}>
              <button type="button" onClick={() => open(a.id)} className="text-gray-700 dark:text-gray-300">
                {a.competitorName}
                <span className="text-gray-400"> · {a.status === 'completed' ? a.score : a.status === 'failed' ? 'falló' : '…'} · {fmtDate(a.createdAt)}</span>
              </button>
              <button type="button" onClick={() => remove(a.id)} title="Borrar comparación"
                className="p-0.5 text-gray-400 hover:text-red-600 opacity-0 group-hover:opacity-100 focus:opacity-100">
                <Icon as={Trash2} size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      {running && (
        <div className="mt-4 flex items-center gap-2 text-sm text-blue-700 dark:text-blue-400">
          <LoadingSpinner size="sm" className="flex-shrink-0" />
          {active.errorMsg || 'Iniciando…'} <span className="text-xs text-blue-500">({active.competitorName})</span>
        </div>
      )}
      {active?.status === 'failed' && (
        <p className="mt-4 text-sm text-red-600 dark:text-red-400">La comparación con {active.competitorName} falló: {active.errorMsg || 'error desconocido'}</p>
      )}
      {active?.status === 'completed' && active.comparison && (
        <ComparisonResult audit={active} onCreateTask={onCreateTask} />
      )}
    </div>
  )
}
