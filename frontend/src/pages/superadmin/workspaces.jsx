import { useState, useMemo, useEffect } from 'react'
import api from '../../api/client'
import LoadingSpinner from '../../components/LoadingSpinner'
import { StatusBadge, STATUS_LABELS, SortTh, fmtTokens, fmtBytes, timeAgo } from './shared'
import { matchesSearch } from '../../utils/textSearch'
import { DeletionBadge } from './inactivity'

// Lista de todos los workspaces de la plataforma. Orden client-side (la lista llega
// completa de GET /superadmin/workspaces), clickeando cualquier encabezado.
//
// Tokens IA = consumo del MES EN CURSO (AiTokenLog desde el 1°) contra el tope
// mensual del workspace. Último ingreso = el login más reciente de cualquier
// miembro (UserLogin); la impersonación desde este panel no cuenta.
//
// Arriba, el estado del borrado automático por inactividad y los filtros "Para
// eliminar" (solicitud viva) y "Se marcarían" (vista previa de lo que haría el
// barrido diario: mismo cálculo que el cron, viene resuelto del backend).

const FILTERS = [
  { id: 'all',      label: 'Todos',          test: () => true },
  { id: 'deletion', label: 'Para eliminar',  test: w => !!w.deletion },
  { id: 'eligible', label: 'Se marcarían',   test: w => !!w.inactivity?.eligible },
]

// Dirección con la que arranca cada columna al clickearla por primera vez: textos
// alfabético, números y fechas de mayor a menor / más reciente primero.
const SORT_DEFAULT_DIR = {
  name: 'asc', status: 'asc', members: 'desc', projects: 'desc',
  tokens: 'desc', storage: 'desc', createdAt: 'desc', lastLoginAt: 'desc',
}

// `lastLoginAt` es null si nadie entró nunca: "nunca" no es una fecha, así que esas
// filas van al final en las dos direcciones (ver el comparador).
function sortValue(w, col) {
  switch (col) {
    case 'name':        return (w.name || w.slug || '').toLowerCase()
    case 'status':      return (STATUS_LABELS[w.status]?.label || w.status || '').toLowerCase()
    case 'members':     return w.memberCount ?? 0
    case 'projects':    return w.projectCount ?? 0
    case 'tokens':      return w.monthlyTokenUsed ?? 0
    case 'storage':     return Number(w.storageUsedBytes) || 0
    case 'createdAt':   return new Date(w.createdAt).getTime()
    case 'lastLoginAt': return w.lastLoginAt ? new Date(w.lastLoginAt).getTime() : null
    default:            return 0
  }
}

const fmtDate = d => new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })
const fmtDateTime = d => new Date(d).toLocaleString('es-AR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

function usageColor(pct) {
  return pct >= 100 ? 'text-red-500 dark:text-red-400'
       : pct >= 80  ? 'text-amber-500 dark:text-amber-400'
       : 'text-gray-700 dark:text-gray-300'
}

function TokensCell({ w }) {
  const used  = w.monthlyTokenUsed  ?? 0
  const limit = w.monthlyTokenLimit ?? 1000000
  const pct   = limit > 0 ? Math.round((used / limit) * 100) : 0
  return (
    <>
      <p className={`font-medium ${limit > 0 ? usageColor(pct) : 'text-gray-700 dark:text-gray-300'}`}>{fmtTokens(used)}</p>
      <p className="text-xs text-gray-400">{limit > 0 ? `de ${fmtTokens(limit)}` : 'sin tope'}</p>
    </>
  )
}

function StorageCell({ w }) {
  const used       = Number(w.storageUsedBytes) || 0
  const limitMb    = w.storageLimitMb ?? 20480
  const limitBytes = limitMb * 1024 * 1024
  const pct        = limitMb > 0 ? Math.round((used / limitBytes) * 100) : 0
  return (
    <>
      <p className={`font-medium ${limitMb > 0 ? usageColor(pct) : 'text-gray-700 dark:text-gray-300'}`}>{fmtBytes(used)}</p>
      <p className="text-xs text-gray-400">{limitMb > 0 ? `de ${fmtBytes(limitBytes)}` : 'ilimitado'}</p>
    </>
  )
}

function InactivityBanner({ cfg, counts, onShow }) {
  const link = (id, text) => (
    <button onClick={() => onShow(id)} className="underline underline-offset-2 hover:no-underline">{text}</button>
  )
  if (!cfg.retentionOk) {
    return (
      <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-4 py-3 text-sm text-red-700 dark:text-red-300">
        El borrado por inactividad no corre: el historial de logins se guarda {cfg.retentionDays} días y el umbral es de {cfg.days}.
        Subí la retención o bajá el umbral en Configuración → Operativo.
      </div>
    )
  }
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm ${
      cfg.enabled
        ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200'
        : 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
    }`}>
      <strong>Borrado automático por inactividad: {cfg.enabled ? 'prendido' : 'apagado'}.</strong>{' '}
      {cfg.days} días sin ingresos marcan el workspace; se borra {cfg.graceDays} días después si nadie entra.{' '}
      {cfg.enabled ? (
        <>
          {link('deletion', `${counts.deletion} para eliminar`)} · {link('eligible', `${counts.eligible} se marcan en el próximo barrido`)}.
        </>
      ) : (
        <>
          Si lo prendés, se marcarían {link('eligible', `${counts.eligible} workspace${counts.eligible !== 1 ? 's' : ''}`)}.
          Se prende en Configuración → Operativo.
        </>
      )}
    </div>
  )
}

export function SectionWorkspaces({ workspaces, loading, onSelectWorkspace }) {
  const [search,  setSearch]  = useState('')
  const [sortBy,  setSortBy]  = useState('createdAt')
  const [sortDir, setSortDir] = useState('desc')
  const [filter,  setFilter]  = useState('all')
  const [cfg,     setCfg]     = useState(null)

  useEffect(() => {
    api.get('/superadmin/inactivity').then(({ data }) => setCfg(data)).catch(() => {})
  }, [])

  const counts = useMemo(() => Object.fromEntries(
    FILTERS.map(f => [f.id, workspaces.filter(f.test).length])
  ), [workspaces])

  function handleSort(col) {
    if (col === sortBy) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortBy(col); setSortDir(SORT_DEFAULT_DIR[col] || 'desc') }
  }

  const rows = useMemo(() => {
    const test = FILTERS.find(f => f.id === filter)?.test || (() => true)
    const matches = workspaces.filter(w => test(w) && (matchesSearch(w.name, search) || matchesSearch(w.slug, search)))
    return matches.sort((a, b) => {
      const va = sortValue(a, sortBy), vb = sortValue(b, sortBy)
      if (va === null || vb === null) return va === vb ? 0 : (va === null ? 1 : -1)
      const cmp = typeof va === 'string' ? va.localeCompare(vb, 'es') : va - vb
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [workspaces, search, sortBy, sortDir, filter])

  const th = { sortBy, sortDir, onSort: handleSort }

  return (
    <div className="space-y-4">
      {cfg && <InactivityBanner cfg={cfg} counts={counts} onShow={setFilter} />}

      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 className="font-semibold text-gray-900 dark:text-white">Workspaces</h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Tokens IA: consumo de este mes. Último ingreso: login más reciente de cualquier miembro.
            </p>
          </div>
          <input
            type="text"
            placeholder="Buscar..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500 w-48"
          />
        </div>

        <div className="flex gap-1 px-5 pt-3">
          {FILTERS.map(f => (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className={`px-3 py-1 text-xs font-medium rounded-full transition-colors ${
                filter === f.id
                  ? 'bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'
              }`}>
              {f.label} <span className="opacity-60">{counts[f.id]}</span>
            </button>
          ))}
        </div>

        {loading ? (
          <LoadingSpinner size="sm" className="py-8" />
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-gray-400 text-sm">No hay workspaces.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700 text-xs text-gray-400 dark:text-gray-500">
                  <SortTh label="Workspace"         col="name"        {...th} />
                  <SortTh label="Estado"            col="status"      {...th} />
                  <SortTh label="Miembros"          col="members"     {...th} align="right" title="Miembros activos" />
                  <SortTh label="Proyectos"         col="projects"    {...th} align="right" title="Proyectos activos" />
                  <SortTh label="Tokens IA (mes)"   col="tokens"      {...th} align="right" title="Tokens de IA consumidos en el mes en curso, contra el tope mensual del workspace" />
                  <SortTh label="Almacenamiento"    col="storage"     {...th} align="right" />
                  <SortTh label="Creado"            col="createdAt"   {...th} />
                  <SortTh label="Último ingreso"    col="lastLoginAt" {...th} title="Login más reciente de cualquier miembro (la impersonación no cuenta)" />
                  <th className="w-6" />
                </tr>
              </thead>
              <tbody>
                {rows.map(w => (
                  <tr key={w.id}
                    onClick={() => onSelectWorkspace(w)}
                    className="border-b border-gray-100 dark:border-gray-700/50 last:border-0 hover:bg-gray-50 dark:hover:bg-gray-700/50 cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900 dark:text-white">{w.name}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{w.slug}</p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={w.status} />
                        <DeletionBadge w={w} />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-gray-700 dark:text-gray-300 tabular-nums">{w.memberCount}</td>
                    <td className="px-4 py-3 text-right font-medium text-gray-700 dark:text-gray-300 tabular-nums">{w.projectCount}</td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap"><TokensCell w={w} /></td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap"><StorageCell w={w} /></td>
                    <td className="px-4 py-3 text-gray-500 dark:text-gray-400 whitespace-nowrap">{fmtDate(w.createdAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {w.lastLoginAt ? (
                        <span className="text-gray-700 dark:text-gray-300" title={fmtDateTime(w.lastLoginAt)}>
                          {timeAgo(w.lastLoginAt)}
                        </span>
                      ) : (
                        <span className="text-gray-400">nunca</span>
                      )}
                    </td>
                    <td className="pr-4 text-gray-400">›</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
