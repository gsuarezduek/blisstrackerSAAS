import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import Navbar from '../components/Navbar'
import LoadingSpinner from '../components/LoadingSpinner'
import { linkify } from '../utils/linkify'
import api from '../api/client'
import { avatarUrl } from '../utils/avatarUrl'
import useRoles from '../hooks/useRoles'
import TaskCommentsModal from '../components/TaskCommentsModal'
import { fmtMins, fmtDuration, activeSeconds, workedSplit } from '../utils/format'
import { roleColor } from '../utils/roleColor'
import { useAuth } from '../context/AuthContext'
import { Lock, Palmtree, Bot, RefreshCw } from 'lucide-react'
import { Icon } from '../components/ui/Icon'
import { matchesSearch } from '../utils/textSearch'
import AgentAvatar from '../components/ui/AgentAvatar'
import AgentLink from '../components/AgentLink'
import UserLink from '../components/UserLink'
import RoleBadge from '../components/RoleBadge'
import {
  plural, agentRowName, splitAgents, workingAgentsByOwner, sharedOwner, fmtClock,
} from '../utils/realtimeView'

// Orden de la página, a propósito: primero las PERSONAS (trabajando → terminaron), después
// los agentes, y al final quienes no tienen jornada hoy en una franja compacta. Antes los
// agentes iban entre "Activos" y "Finalizaron", así que un día con poca gente (o un
// domingo) quedaban arriba del equipo; y "No iniciaron jornada" eran tarjetas grandes y
// apagadas que ocupaban media pantalla sin decir nada.

const SECTION_HEADING = 'text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-4'
const GRID = 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4'

function scrollToId(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

// Tarjeta de un agente de IA TRABAJANDO. Deliberadamente más chica que UserCard: un agente
// no abre jornada, así que no tiene punto de estado, ni "jornada iniciada hace X", ni
// pendientes/bloqueadas propias (sus bloqueos los atiende su dueño, en el panel "Agentes"
// del Dashboard). Lo que importa acá es qué está haciendo ahora. Los agentes en reposo van
// en AgentIdleRow, una línea cada uno.
function AgentCard({ row, now, onOpenTask, showOwner, highlighted }) {
  const { agent, owner, currentTasks, stats } = row

  return (
    <div
      id={`agent-${row.key}`}
      className={`scroll-mt-24 bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-5 transition-shadow ${
        highlighted ? 'ring-2 ring-primary-400 ring-offset-2 dark:ring-offset-gray-900' : ''
      }`}
    >
      <div className="flex items-center gap-3.5">
        <AgentLink agentId={agent?.id}>
          <AgentAvatar agent={agent} size="md" />
        </AgentLink>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <AgentLink agentId={agent?.id}>
              <p className="font-semibold text-gray-900 dark:text-white truncate hover:text-primary-600 dark:hover:text-primary-400 transition-colors">
                {agentRowName(row)}
              </p>
            </AgentLink>
            {agent?.teamRole && <RoleBadge role={agent.teamRole} />}
          </div>
          {showOwner && (
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              de <UserLink userId={owner.id} className="hover:text-primary-600 dark:hover:text-primary-400">{owner.name}</UserLink>
            </p>
          )}
        </div>
        <span className="text-xs font-medium flex-shrink-0 text-primary-600 dark:text-primary-400 inline-flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-primary-500 animate-pulse" />
          {currentTasks.length} en curso
        </span>
      </div>

      <ul className="mt-3 space-y-2">
        {currentTasks.map((t, i) => (
          <li key={t.id ?? `m${i}`} className="bg-gray-50 dark:bg-gray-700/40 rounded-xl px-3 py-2">
            {t.masked ? (
              <p className="text-sm text-gray-400 dark:text-gray-500 inline-flex items-center gap-1.5">
                <Icon as={Lock} size={13} />Trabajando en un proyecto privado
              </p>
            ) : (
              <p
                onClick={() => onOpenTask(t)}
                className="text-sm text-gray-700 dark:text-gray-300 leading-snug break-words cursor-pointer hover:text-primary-600 dark:hover:text-primary-400 line-clamp-2"
              >
                {linkify(t.description)}
              </p>
            )}
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
              {t.project?.name}
              {t.startedAt && <> · hace {fmtDuration(activeSeconds(t, now))}</>}
            </p>
          </li>
        ))}
      </ul>

      {stats.completedToday > 0 && (
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-3">
          ✓ {plural(stats.completedToday, 'completada', 'completadas')} hoy · {fmtMins(stats.minutesToday)}
        </p>
      )}
    </div>
  )
}

// Agente en reposo: una línea. No tiene nada en curso que mostrar, y como tarjeta quedaba
// medio vacía (se estiraba a la altura de la de al lado).
function AgentIdleRow({ row, showOwner, highlighted }) {
  const { agent, owner, stats } = row
  return (
    <li
      id={`agent-${row.key}`}
      className={`scroll-mt-24 flex items-center gap-3 px-3 py-2.5 rounded-xl transition-shadow ${
        highlighted ? 'ring-2 ring-primary-400' : ''
      }`}
    >
      <AgentLink agentId={agent?.id}>
        <AgentAvatar agent={agent} size="sm" />
      </AgentLink>
      <div className="min-w-0 flex-1">
        <AgentLink agentId={agent?.id}>
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate hover:text-primary-600 dark:hover:text-primary-400 transition-colors">
            {agentRowName(row)}
          </p>
        </AgentLink>
        {showOwner && (
          <p className="text-xs text-gray-400 dark:text-gray-500 truncate">
            de <UserLink userId={owner.id} className="hover:text-primary-600 dark:hover:text-primary-400">{owner.name}</UserLink>
          </p>
        )}
      </div>
      <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums flex-shrink-0">
        {stats.completedToday > 0
          ? <>✓ {stats.completedToday} hoy · {fmtMins(stats.minutesToday)}</>
          : 'Sin actividad hoy'}
      </span>
    </li>
  )
}

const REFRESH_INTERVAL = 30 // seconds

function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

// Tiempo transcurrido de la JORNADA (workDay) — no es una tarea, no tiene sesiones ni pausas.
function elapsed(startedAt, now) {
  if (!startedAt) return null
  return fmtDuration((now - new Date(startedAt)) / 1000)
}

function Avatar({ user, size = 'w-10 h-10' }) {
  return (
    <img
      src={avatarUrl(user.avatar)}
      alt={user.name}
      className={`${size} rounded-full object-cover border border-gray-200 dark:border-gray-600 flex-shrink-0`}
    />
  )
}

// Botón para seguir/dejar de seguir la tarea actual de otra persona sin abrir el modal.
// Seguirla te agrega a los destinatarios de la notificación cuando se completa.
function FollowToggle({ task }) {
  const [following, setFollowing] = useState(!!task.following)
  const [saving, setSaving] = useState(false)

  useEffect(() => { setFollowing(!!task.following) }, [task.id, task.following])

  async function toggle(e) {
    e.stopPropagation()
    if (saving) return
    setSaving(true)
    const next = !following
    setFollowing(next)  // optimista
    try {
      if (next) await api.post(`/tasks/${task.id}/follow`)
      else      await api.delete(`/tasks/${task.id}/follow`)
    } catch {
      setFollowing(!next)  // revertir
    } finally {
      setSaving(false)
    }
  }

  return (
    <button
      onClick={toggle}
      title={following ? 'Dejar de seguir esta tarea' : 'Seguir esta tarea: te avisamos cuando se complete'}
      className={`flex-shrink-0 text-xs px-2 py-1.5 rounded-lg border transition-colors ${
        following
          ? 'bg-primary-600 border-primary-600 text-white'
          : 'bg-white dark:bg-gray-800 border-primary-200 dark:border-primary-700 text-primary-500 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/30'
      }`}
    >
      {following ? 'Siguiendo' : 'Seguir'}
    </button>
  )
}

function Stat({ value, label, tone }) {
  return (
    <div className="min-w-0">
      <p className={`text-lg font-semibold tabular-nums leading-tight ${tone ?? 'text-gray-900 dark:text-white'}`}>{value}</p>
      <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
    </div>
  )
}

function UserCard({ entry, now, onOpenUser, onOpenTask, ownUserId, workingAgents, onJumpToAgent }) {
  const { user, workDay, currentTask, stats } = entry
  const { labelFor } = useRoles()
  const isActive = !workDay.endedAt
  const hasTask = !!currentTask
  const isOwn = user.id === ownUserId
  const worked = workedSplit(stats.totalMinutes, stats.agentMinutes)
  const statCols = stats.blocked > 0 ? 'grid-cols-4' : 'grid-cols-3'

  return (
    <div className={`bg-white dark:bg-gray-800 rounded-2xl border-2 p-5 flex flex-col gap-4 transition-all ${
      hasTask ? 'border-primary-300 shadow-md shadow-primary-50/30' :
      isActive ? 'border-gray-200 dark:border-gray-600' : 'border-gray-100 dark:border-gray-700 opacity-60'
    }`}>
      {/* User header — click en avatar/nombre → perfil de la persona */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => onOpenUser(user)}
          className="flex items-center gap-3.5 flex-1 min-w-0 text-left group rounded-xl -m-1 p-1 hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors"
          title="Ver perfil de esta persona"
        >
          <div className="relative flex-shrink-0">
            <Avatar user={user} size="w-16 h-16" />
            <span className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full border-2 border-white dark:border-gray-800 ${
              !isActive ? 'bg-gray-300' :
              hasTask ? 'bg-primary-500 animate-pulse' : 'bg-green-400'
            }`} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-gray-900 dark:text-white truncate group-hover:text-primary-600 dark:group-hover:text-primary-400 transition-colors">{user.name}</p>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${roleColor(user.role)}`}>
              {labelFor(user.role)}
            </span>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 tabular-nums">
              {isActive
                ? <>En jornada desde {fmtClock(workDay.startedAt)} · {elapsed(workDay.startedAt, now)}</>
                : <>Jornada {fmtClock(workDay.startedAt)}–{fmtClock(workDay.endedAt)}</>}
            </p>
          </div>
        </button>
        <div className="text-right flex-shrink-0 self-start">
          {!isActive && <span className="text-xs text-gray-400 dark:text-gray-500 bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded-full">Finalizó</span>}
          {isActive && !hasTask && <span className="text-xs text-green-600 bg-green-50 dark:bg-green-900/30 dark:text-green-400 px-2 py-1 rounded-full">Disponible</span>}
          {hasTask && (
            <div className="text-right">
              <p className="text-xs text-gray-400 dark:text-gray-500">En tarea</p>
              <p className="text-sm font-bold text-primary-600 tabular-nums">{fmtDuration(activeSeconds(currentTask, now))}</p>
            </div>
          )}
        </div>
      </div>

      {/* Current task — click → comentarios de la tarea; + seguir si no es tu propia tarea.
          Proyecto privado sin acceso (ver concepto "Proyectos privados"): el backend ya
          enmascaró la tarea — se muestra solo el nombre del proyecto, sin descripción,
          sin poder abrirla ni seguirla. */}
      {hasTask && currentTask.masked && (
        <div className="bg-gray-50 dark:bg-gray-700/40 rounded-xl px-4 py-3 flex items-center gap-2">
          <Icon as={Lock} size={14} className="text-gray-400 dark:text-gray-500 flex-shrink-0" />
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Está trabajando en <span className="font-medium text-gray-800 dark:text-gray-300">{currentTask.project.name}</span>
          </p>
        </div>
      )}
      {hasTask && !currentTask.masked && (
        <div className="bg-primary-50 dark:bg-primary-900/20 rounded-xl px-4 py-3 flex items-start gap-2">
          <button
            onClick={() => onOpenTask(currentTask)}
            className="flex items-start gap-2 text-left flex-1 min-w-0 hover:opacity-80 transition-opacity"
            title="Ver la tarea completa y sus comentarios"
          >
            <span className="text-primary-400 mt-0.5">▶</span>
            <div className="min-w-0">
              {/* Hasta 3 renglones: la descripción entera está a un clic, en el modal. */}
              <p className="text-sm font-medium text-primary-900 dark:text-primary-300 whitespace-pre-wrap break-words line-clamp-3">{linkify(currentTask.description)}</p>
              <span className="text-xs bg-white dark:bg-gray-800 text-primary-600 dark:text-primary-400 border border-primary-200 dark:border-primary-700 rounded px-2 py-0.5 mt-1.5 inline-block">
                {currentTask.project.name}
              </span>
            </div>
          </button>
          {!isOwn && <FollowToggle task={currentTask} />}
        </div>
      )}

      {!hasTask && isActive && (
        <div className="bg-gray-50 dark:bg-gray-700/30 rounded-xl px-4 py-3 text-center">
          <p className="text-xs text-gray-400 dark:text-gray-500">Sin tarea activa en este momento</p>
        </div>
      )}

      {/* Números del día: cada uno en su columna (número arriba, rótulo abajo). Antes iban
          todos en una fila con el desglose de horas y el contador de agentes, y en un
          tercio de ancho cada texto se partía en 4–5 renglones. */}
      <div className="border-t dark:border-gray-700 pt-3">
        <div className={`grid ${statCols} gap-2`}>
          <Stat value={stats.completed} label="completadas" />
          <Stat value={stats.pending} label="pendientes" />
          {stats.blocked > 0 && <Stat value={stats.blocked} label="bloqueadas" tone="text-red-600 dark:text-red-400" />}
          <Stat value={fmtMins(worked.total)} label="registradas" />
        </div>
        {worked.hasAgent && (
          <p
            className="text-xs text-gray-400 dark:text-gray-500 mt-2"
            title="El tiempo de los agentes de IA cuenta como trabajo del proyecto y consume las horas contratadas. Las métricas de la persona siguen midiendo solo sus horas."
          >
            {fmtMins(worked.person)} propias · <Icon as={Bot} size={11} className="inline-block align-[-1px]" /> {fmtMins(worked.agent)} de {isOwn ? 'tus' : 'sus'} agentes
          </p>
        )}
      </div>

      {/* Sus agentes trabajando ahora: chips que llevan a la tarjeta del agente. */}
      {workingAgents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 -mt-1">
          <span className="text-xs text-gray-500 dark:text-gray-400 mr-0.5">{isOwn ? 'Tus' : 'Sus'} agentes ahora:</span>
          {workingAgents.map(a => (
            <button
              key={a.key}
              onClick={() => onJumpToAgent(a.key)}
              title="Ver qué está haciendo"
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 dark:border-gray-600 pl-0.5 pr-2.5 py-0.5 text-xs text-gray-700 dark:text-gray-300 hover:border-primary-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors max-w-full"
            >
              <AgentAvatar agent={a.agent} size="xs" />
              <span className="truncate">{agentRowName(a)}</span>
              <span className="w-1.5 h-1.5 rounded-full bg-primary-500 animate-pulse flex-shrink-0" />
            </button>
          ))}
        </div>
      ) : stats.agentInProgress > 0 && (
        // Respaldo: el contador incluye tareas de agente arrastradas de días anteriores,
        // que la lista de agentes (solo el workDay de hoy) no trae.
        <p className="text-xs text-gray-500 dark:text-gray-400 -mt-1 inline-flex items-center gap-1">
          <Icon as={Bot} size={13} />{plural(stats.agentInProgress, 'tarea', 'tareas')} de {isOwn ? 'tus' : 'sus'} agentes en curso
        </p>
      )}
    </div>
  )
}

// Persona sin jornada hoy (no la inició o está de licencia): un chip, no una tarjeta.
function AbsentChip({ user, note, icon, onOpen }) {
  return (
    <button
      onClick={() => onOpen(user)}
      title="Ver perfil de esta persona"
      className="flex items-center gap-2.5 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl pl-1.5 pr-3 py-1.5 text-left hover:border-gray-300 dark:hover:border-gray-500 transition-colors"
    >
      <Avatar user={user} size="w-8 h-8" />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 truncate">{user.name}</span>
        {note && (
          <span className="block text-xs text-gray-400 dark:text-gray-500 truncate">
            {icon && <Icon as={icon} size={11} className="inline-block align-[-1px] mr-1" />}{note}
          </span>
        )}
      </span>
    </button>
  )
}

function Pill({ dot, icon, children, target }) {
  return (
    <button
      onClick={target ? () => scrollToId(target) : undefined}
      disabled={!target}
      className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-2 flex items-center gap-2 enabled:hover:border-gray-300 dark:enabled:hover:border-gray-500 transition-colors disabled:cursor-default"
    >
      {dot && <span className={`w-2 h-2 rounded-full ${dot}`} />}
      {icon && <span className="text-gray-400"><Icon as={icon} size={14} /></span>}
      <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{children}</span>
    </button>
  )
}

export default function RealTime() {
  const { labelFor } = useRoles()
  const { user: authUser } = useAuth()
  const [entries, setEntries] = useState([])
  const [notStarted, setNotStarted] = useState([])
  const [onLeave, setOnLeave] = useState([])
  const [agents, setAgents] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [, setCountdown] = useState(REFRESH_INTERVAL)
  const [lastUpdate, setLastUpdate] = useState(null)
  const navigate = useNavigate()
  const [commentTask, setCommentTask] = useState(null)
  const [search, setSearch] = useState('')
  const [highlightedAgent, setHighlightedAgent] = useState(null)
  const highlightTimer = useRef(null)
  const now = useNow()

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      const { data: res } = await api.get('/realtime')
      const sorted = [...res.entries].sort((a, b) => {
        // Cerrados al final
        const aEnded = !!a.workDay.endedAt
        const bEnded = !!b.workDay.endedAt
        if (aEnded !== bEnded) return aEnded ? 1 : -1
        // Dentro de activos: con tarea en curso primero, luego sin tarea
        const aTime = a.currentTask?.startedAt ? new Date(a.currentTask.startedAt).getTime() : null
        const bTime = b.currentTask?.startedAt ? new Date(b.currentTask.startedAt).getTime() : null
        if (aTime && bTime) return bTime - aTime   // más reciente arriba
        if (aTime) return -1
        if (bTime) return 1
        return a.user.name.localeCompare(b.user.name)
      })
      setEntries(sorted)
      setNotStarted(res.notStarted)
      setOnLeave(res.onLeave ?? [])
      setAgents(res.agents ?? [])
      setLastUpdate(new Date())
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
      setRefreshing(false)
      setCountdown(REFRESH_INTERVAL)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Auto-refresh: cada REFRESH_INTERVAL segundos desde la última carga (manual o automática).
  // El contador no se muestra: un número que cambia cada segundo distraía más de lo que informaba.
  useEffect(() => {
    const t = setInterval(() => {
      setCountdown(prev => {
        if (prev <= 1) { load(); return REFRESH_INTERVAL }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => () => clearTimeout(highlightTimer.current), [])

  function jumpToAgent(key) {
    scrollToId(`agent-${key}`)
    setHighlightedAgent(key)
    clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlightedAgent(null), 1800)
  }

  const q = search.trim().toLowerCase()
  const matchUser = name => !q || matchesSearch(name, q)

  const active = entries.filter(e => !e.workDay.endedAt && matchUser(e.user.name))
  const finished = entries.filter(e => e.workDay.endedAt && matchUser(e.user.name))
  const filteredNotStarted = notStarted.filter(u => matchUser(u.name))
  const filteredOnLeave = onLeave.filter(u => matchUser(u.name))
  // El buscador matchea por nombre del agente O de su dueño: buscar a una persona tiene
  // que mostrar también lo que están haciendo sus agentes.
  const filteredAgents = agents.filter(a => matchUser(a.agent?.label ?? '') || matchUser(a.owner?.name ?? ''))
  const { working: workingAgents, idle: idleAgents } = splitAgents(filteredAgents)
  const agentsOwner = sharedOwner(filteredAgents)
  // Los chips de la tarjeta de cada persona salen de la lista SIN filtrar: buscar a una
  // persona no tiene que esconderle sus agentes.
  const agentsByOwner = workingAgentsByOwner(agents)

  const workingNow = entries.filter(e => !e.workDay.endedAt && e.currentTask).length
  const activeToday = entries.filter(e => !e.workDay.endedAt).length
  const finishedCount = entries.length - activeToday
  const agentsWorkingNow = agents.filter(a => a.currentTasks.length > 0).length
  const nothingMatches = !loading && q && active.length + finished.length + filteredAgents.length
    + filteredNotStarted.length + filteredOnLeave.length === 0

  const fmtLeaveEnd = iso =>
    new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })

  const userCardProps = {
    now,
    onOpenUser: u => navigate(`/users/${u.id}`),
    onOpenTask: setCommentTask,
    ownUserId: authUser?.id,
    onJumpToAgent: jumpToAgent,
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navbar />
      <main className="max-w-6xl mx-auto px-4 py-8">

        {/* Header */}
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <span className="w-2.5 h-2.5 bg-green-500 rounded-full animate-pulse inline-block" />
              Actividad en tiempo real del equipo
            </h1>
            <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">
              {new Date().toLocaleDateString('es-AR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </p>
          </div>
          <div className="text-right flex-shrink-0">
            <button
              onClick={load}
              disabled={refreshing}
              title={`Se actualiza sola cada ${REFRESH_INTERVAL} segundos`}
              className="inline-flex items-center gap-1.5 text-sm text-primary-600 hover:text-primary-700 dark:text-primary-400 font-medium disabled:opacity-60"
            >
              <Icon as={RefreshCw} size={14} className={refreshing ? 'animate-spin' : ''} />
              Actualizar
            </button>
            {loadError ? (
              <p className="text-xs text-red-500 mt-1">No se pudo actualizar</p>
            ) : lastUpdate && (
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 tabular-nums">
                Actualizado {fmtClock(lastUpdate.toISOString())}
              </p>
            )}
          </div>
        </div>

        {/* Search */}
        <div className="relative mb-6">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
            <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z" clipRule="evenodd" />
          </svg>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar persona o agente..."
            className="w-full pl-9 pr-9 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-xl py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4">
                <path d="M5.28 4.22a.75.75 0 0 0-1.06 1.06L6.94 8l-2.72 2.72a.75.75 0 1 0 1.06 1.06L8 9.06l2.72 2.72a.75.75 0 0 0-1.06-1.06L9.06 8l2.72-2.72a.75.75 0 0 0-1.06-1.06L8 6.94 5.28 4.22Z" />
              </svg>
            </button>
          )}
        </div>

        {/* Resumen — cada píldora lleva a su sección. Mismo color que la tarjeta: naranja =
            trabajando (estado IN_PROGRESS en toda la app), verde = disponible. */}
        {!loading && (
          <div className="flex gap-3 mb-8 flex-wrap">
            <Pill dot="bg-primary-500 animate-pulse" target={workingNow > 0 ? 'sec-activos' : null}>
              {workingNow} trabajando ahora
            </Pill>
            <Pill dot="bg-green-400" target={activeToday > 0 ? 'sec-activos' : null}>
              {plural(activeToday, 'activo', 'activos')} hoy
            </Pill>
            {agentsWorkingNow > 0 && (
              <Pill icon={Bot} target="sec-agentes">
                {plural(agentsWorkingNow, 'agente trabajando', 'agentes trabajando')}
              </Pill>
            )}
            {finishedCount > 0 && (
              <Pill dot="bg-gray-300" target="sec-finalizaron">
                {finishedCount} {finishedCount === 1 ? 'finalizó' : 'finalizaron'} jornada
              </Pill>
            )}
            {onLeave.length > 0 && (
              <Pill icon={Palmtree} target="sec-sin-jornada">{onLeave.length} de licencia</Pill>
            )}
            {notStarted.length > 0 && (
              <Pill dot="bg-gray-200 dark:bg-gray-600" target="sec-sin-jornada">{notStarted.length} sin jornada</Pill>
            )}
          </div>
        )}

        {loading && (
          <LoadingSpinner className="py-20" />
        )}

        {nothingMatches && (
          <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-12">
            Nadie coincide con «{search.trim()}».
          </p>
        )}

        {/* 1. Personas trabajando */}
        {active.length > 0 && (
          <section id="sec-activos" className="mb-8 scroll-mt-24">
            <h2 className={SECTION_HEADING}>Activos ahora</h2>
            <div className={GRID}>
              {active.map(entry => (
                <UserCard
                  key={entry.user.id}
                  entry={entry}
                  workingAgents={agentsByOwner.get(entry.user.id) ?? []}
                  {...userCardProps}
                />
              ))}
            </div>
          </section>
        )}

        {/* 2. Personas que ya cerraron la jornada */}
        {finished.length > 0 && (
          <section id="sec-finalizaron" className="mb-8 scroll-mt-24">
            <h2 className={SECTION_HEADING}>Finalizaron jornada</h2>
            <div className={GRID}>
              {finished.map(entry => (
                <UserCard
                  key={entry.user.id}
                  entry={entry}
                  workingAgents={agentsByOwner.get(entry.user.id) ?? []}
                  {...userCardProps}
                />
              ))}
            </div>
          </section>
        )}

        {/* 3. Agentes — filas propias, no un contador dentro de su dueño. Trabajando: tarjeta;
            en reposo: una línea. */}
        {filteredAgents.length > 0 && (
          <section id="sec-agentes" className="mb-8 scroll-mt-24">
            <h2 className={SECTION_HEADING}>
              Agentes de IA
              {agentsOwner && (
                <span className="normal-case font-normal tracking-normal text-gray-400 dark:text-gray-500"> · de {agentsOwner.name}</span>
              )}
            </h2>
            {workingAgents.length > 0 && (
              <div className={GRID}>
                {workingAgents.map(a => (
                  <AgentCard
                    key={a.key}
                    row={a}
                    now={now}
                    onOpenTask={setCommentTask}
                    showOwner={!agentsOwner}
                    highlighted={highlightedAgent === a.key}
                  />
                ))}
              </div>
            )}
            {idleAgents.length > 0 && (
              <div className={workingAgents.length > 0 ? 'mt-4' : ''}>
                {workingAgents.length > 0 && (
                  <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">En reposo</p>
                )}
                <ul className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-2">
                  {idleAgents.map(a => (
                    <AgentIdleRow
                      key={a.key}
                      row={a}
                      showOwner={!agentsOwner}
                      highlighted={highlightedAgent === a.key}
                    />
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* 4. Sin jornada hoy: de licencia y los que todavía no la iniciaron, en chips.
            "Sin jornada" y no "Ausentes": a las 9:05 quien no la abrió todavía no está ausente. */}
        {(filteredOnLeave.length > 0 || filteredNotStarted.length > 0) && (
          <section id="sec-sin-jornada" className="mb-8 scroll-mt-24">
            <h2 className={SECTION_HEADING}>Sin jornada hoy</h2>
            <div className="space-y-4">
              {filteredOnLeave.length > 0 && (
                <div>
                  <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">De licencia · {filteredOnLeave.length}</p>
                  <div className="flex flex-wrap gap-2">
                    {/* Vista de equipo: no se muestra el tipo de licencia. */}
                    {filteredOnLeave.map(u => (
                      <AbsentChip
                        key={u.id}
                        user={u}
                        icon={Palmtree}
                        note={`hasta ${fmtLeaveEnd(u.endDate)}`}
                        onOpen={usr => navigate(`/users/${usr.id}`)}
                      />
                    ))}
                  </div>
                </div>
              )}
              {filteredNotStarted.length > 0 && (
                <div>
                  <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">No iniciaron · {filteredNotStarted.length}</p>
                  <div className="flex flex-wrap gap-2">
                    {filteredNotStarted.map(u => (
                      <AbsentChip
                        key={u.id}
                        user={u}
                        note={labelFor(u.role)}
                        onOpen={usr => navigate(`/users/${usr.id}`)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {commentTask && (
        <TaskCommentsModal
          task={commentTask}
          onClose={() => setCommentTask(null)}
        />
      )}
    </div>
  )
}
