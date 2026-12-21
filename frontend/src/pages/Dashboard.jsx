import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import Navbar from '../components/Navbar'
import LoadingSpinner from '../components/LoadingSpinner'
import TaskCard from '../components/TaskCard'
import AddTaskModal from '../components/AddTaskModal'
import InactivityModal from '../components/InactivityModal'
import TaskCommentsModal from '../components/TaskCommentsModal'
import OnboardingWizard from '../components/OnboardingWizard'
import SetupChecklist from '../components/SetupChecklist'
import HowToButton from '../components/HowToButton'
import { useInactivity } from '../hooks/useInactivity'
import api from '../api/client'
import ConfirmModal from '../components/ConfirmModal'
import NowCard from '../components/dashboard/NowCard'
import LaterTabs from '../components/dashboard/LaterTabs'
import AgentTasksPanel from '../components/dashboard/AgentTasksPanel'
import AgentsWorkingStrip from '../components/dashboard/AgentsWorkingStrip'
import TodayEventsCard from '../components/dashboard/TodayEventsCard'
import { useRewriteSuggestions, RewriteSuggestionsProvider } from '../components/dashboard/RewriteSuggestions'
import useMyAgents from '../hooks/useMyAgents'
import { useAuth } from '../context/AuthContext'
import { completedMinutes, fmtMins, fmtDueDate, effectiveDueDate } from '../utils/format'
import WorkedTime from '../components/ui/WorkedTime'
import {
  SEGUIMIENTO_STATUS_PRIORITY, seguimientoSeenKey, loadSeguimientoSeen, seguimientoSignature, isSeguimientoNew,
  CompletedTaskRow, DailyInsightBlock, SeguimientoSection,
  TODAY_SORT_OPTIONS, normalizeTodaySort, orderTodayTasks, groupBacklogByProject, dueUrgency, isOverdueOpen, groupFutureTasks,
} from './DashboardParts'

function todayLabel() {
  const s = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function greeting() {
  const h = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' }))
  return h < 12 ? 'Buen día' : h < 20 ? 'Buenas tardes' : 'Buenas noches'
}

const LATER_TAB_KEY = 'bliss_dashboard_later_tab'
const BACKLOG_SORT_KEY = 'bliss_dashboard_backlog_sort' // 'desc' (más nuevas primero) | 'asc'
const TODAY_SORT_KEY = 'bliss_dashboard_today_sort' // 'due' (default; antes 'publish') | 'desc' | 'asc'

// Sección del foco del día: título + contador + lista en una sola columna (tarjeta con
// divisores). Reemplaza a la grilla de 2 columnas por estado, que zigzagueaba al leer.
function TaskSection({ title, count, tone = 'default', hint, children }) {
  const titleColor = tone === 'danger' ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-white'
  return (
    <section>
      <div className="flex items-baseline gap-2 mb-2 px-1">
        <h2 className={`text-sm font-semibold ${titleColor}`}>{title}</h2>
        <span className="text-xs text-gray-400">{count}</span>
        {hint && <span className="hidden sm:inline text-xs text-gray-400 dark:text-gray-500 ml-auto">{hint}</span>}
      </div>
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/70">
        {children}
      </div>
    </section>
  )
}

export default function Dashboard() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [workDay, setWorkDay] = useState(null)
  const [showModal, setShowModal] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [elapsed, setElapsed] = useState('')

  const [carryOver, setCarryOver] = useState([])
  const [future, setFuture] = useState([])
  // Tareas que ejecutan mis agentes de IA (Task.isAgentTask) — pestaña "Agentes", fuera del foco.
  const [agentTasks, setAgentTasks] = useState([])
  const myAgents = useMyAgents()
  const [delegated, setDelegated] = useState([])
  const [followedTasks, setFollowedTasks] = useState([])
  const [seguimientoTab, setSeguimientoTab] = useState('SEGUIDAS')  // 'SEGUIDAS' | 'DELEGADAS'
  const [delegatedFilter, setDelegatedFilter] = useState('ALL')
  const [dismissConfirm, setDismissConfirm] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const [seguimientoSeen, setSeguimientoSeen] = useState(() => loadSeguimientoSeen(user?.id))
  const [backlogOpenProjects, setBacklogOpenProjects] = useState(() => new Set())
  // Orden del Backlog por fecha de creación; se recuerda por navegador.
  const [backlogSort, setBacklogSortState] = useState(() => {
    try { return localStorage.getItem(BACKLOG_SORT_KEY) === 'asc' ? 'asc' : 'desc' } catch { return 'desc' }
  })
  function setBacklogSort(dir) {
    setBacklogSortState(dir)
    try { localStorage.setItem(BACKLOG_SORT_KEY, dir) } catch { /* sin storage */ }
  }
  // Orden de "Para hoy": por fecha límite más próxima (default) o por fecha de creación.
  const [todaySort, setTodaySortState] = useState(() => {
    try { return normalizeTodaySort(localStorage.getItem(TODAY_SORT_KEY)) } catch { return 'due' }
  })
  function setTodaySort(key) {
    setTodaySortState(key)
    try { localStorage.setItem(TODAY_SORT_KEY, key) } catch { /* sin storage */ }
  }
  // Panel "Más tarde" (Para hoy / Backlog / Seguimiento / Programadas / Completadas):
  // reemplaza a los 4 acordeones del final. Recuerda la última pestaña por navegador;
  // quien nunca eligió una abre en "Para hoy", que es la lista con la que se trabaja.
  const [laterTab, setLaterTabState] = useState(() => {
    try { return localStorage.getItem(LATER_TAB_KEY) || 'hoy' } catch { return 'hoy' }
  })
  const [finishOpen, setFinishOpen] = useState(false)
  const laterRef = useRef(null)
  const [completedHistory,  setCompletedHistory]  = useState([])
  const [completedSkip,     setCompletedSkip]     = useState(0)
  const [completedHasMore,  setCompletedHasMore]  = useState(false)
  const [completedLoading,  setCompletedLoading]  = useState(false)
  const [autoPausedTask, setAutoPausedTask] = useState(null)
  const [commentTask, setCommentTask] = useState(null)

  // AI Insight
  const [insight, setInsight] = useState(null)
  const [insightLoading, setInsightLoading] = useState(false)
  const [insightRefreshing, setInsightRefreshing] = useState(false)
  const [insightCooldown, setInsightCooldown] = useState(null)
  const [insightExpanded, setInsightExpanded] = useState(false)
  const [insightDismissed, setInsightDismissed] = useState(false)
  // Coach GTD: sugerencias para reformular tareas vagas. Las crea el insight al
  // generarse, así que se vuelven a pedir cuando el insight cambia.
  const rewrites = useRewriteSuggestions({
    reloadKey: insight ? `${insight.id}:${insight.updatedAt}` : null,
    onTaskUpdated: t => handleUpdateTask(t),
  })
  const [workdayError, setWorkdayError] = useState(null)
  const [finishError, setFinishError] = useState('')

  const loadToday = useCallback(async () => {
    setWorkdayError(null)
    try {
      const { data } = await api.get('/workdays/today')
      const { carryOverTasks, futureTasks, agentTasks: agentList, ...wd } = data
      setWorkDay(wd)
      setCarryOver(carryOverTasks ?? [])
      setFuture(futureTasks ?? [])
      setAgentTasks(agentList ?? [])

      const storedId = localStorage.getItem('autoPaused')
      if (storedId) {
        const taskId = Number(storedId)
        const allTasks = [...(wd.tasks ?? []), ...(carryOverTasks ?? [])]
        const task = allTasks.find(t => t.id === taskId && t.status === 'PAUSED')
        if (task) setAutoPausedTask(task)
        else localStorage.removeItem('autoPaused')
      }
    } catch (err) {
      setWorkdayError(err.response?.data?.error || 'Error al cargar la jornada')
    }
  }, [])

  useEffect(() => { loadToday() }, [loadToday])

  // Refrescar cuando se crea una tarea desde el atajo global (tecla N en otra página).
  // Si quedó delegada a otra persona, además refresca Delegadas (no aparece en loadToday()).
  useEffect(() => {
    function onTaskCreated(e) {
      loadToday()
      const task = e.detail
      if (task?.userId && user?.id && task.userId !== user.id) {
        api.get('/tasks/delegated').then(r => setDelegated(r.data)).catch(() => {})
      }
    }
    window.addEventListener('bliss:task-created', onTaskCreated)
    return () => window.removeEventListener('bliss:task-created', onTaskCreated)
  }, [loadToday, user?.id])

  // Corrigió una sesión que había quedado corriendo (ForgottenSessionReview): los minutos cambiaron.
  useEffect(() => {
    window.addEventListener('bliss:session-reviewed', loadToday)
    return () => window.removeEventListener('bliss:session-reviewed', loadToday)
  }, [loadToday])

  // Seguidas + Delegadas. Si un pedido falla, esa lista queda como estaba (en vez de
  // vaciarse en un refresco y perder las novedades). Devuelve las listas frescas (o null).
  const loadSeguimiento = useCallback(() => Promise.all([
    api.get('/tasks/delegated').then(r => r.data).catch(() => null),
    api.get('/tasks/followed').then(r => r.data).catch(() => null),
  ]).then(([del, fol]) => {
    if (del) setDelegated(del)
    if (fol) setFollowedTasks(fol)
    return [del, fol]
  }), [])

  const seguimientoTabInit = useRef(false)
  useEffect(() => {
    loadSeguimiento().then(([del, fol]) => {
      // Pestaña por defecto: Seguidas si hay alguna, si no Delegadas.
      if (!seguimientoTabInit.current) {
        seguimientoTabInit.current = true
        if (!fol?.length && del?.length > 0) setSeguimientoTab('DELEGADAS')
      }
    })
  }, [loadSeguimiento])

  // Las tareas que sigo o delegué las mueven otras personas: refresco cada 60s (solo
  // con la pestaña visible) y al volver a la pestaña, para que el aviso de "nuevas" en
  // Seguimiento aparezca sin recargar.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      loadSeguimiento()
    }
    const t = setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh) }
  }, [loadSeguimiento])

  // La primera vez que una tarea aparece en Seguimiento (recién seguida o delegada) se
  // guarda su firma actual sin marcarla como novedad: solo avisan los cambios posteriores.
  useEffect(() => {
    if (!user?.id) return
    setSeguimientoSeen(prev => {
      const missing = [...followedTasks, ...delegated].filter(t => !t.__deletedNotice && prev[t.id] === undefined)
      if (missing.length === 0) return prev
      const next = { ...prev }
      for (const t of missing) next[t.id] = seguimientoSignature(t)
      try { localStorage.setItem(seguimientoSeenKey(user.id), JSON.stringify(next)) } catch (_) {}
      return next
    })
  }, [followedTasks, delegated, user?.id])

  // Load AI insight once workday is available
  useEffect(() => {
    if (!workDay || workDay.endedAt || user?.dailyInsightEnabled === false) return
    setInsightLoading(true)
    api.get('/insights')
      .then(r => {
        setInsight(r.data)
        const dismissedId = localStorage.getItem('insightDismissed')
        setInsightDismissed(dismissedId === String(r.data.id))
      })
      .catch(() => {})
      .finally(() => setInsightLoading(false))
  }, [workDay?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleRefreshInsight() {
    setInsightRefreshing(true)
    setInsightCooldown(null)
    try {
      const { data } = await api.post('/insights/refresh')
      setInsight(data)
    } catch (err) {
      if (err.response?.status === 429) {
        setInsightCooldown(err.response.data.waitMins)
      }
    } finally {
      setInsightRefreshing(false)
    }
  }

  async function handleInsightFeedback(value) {
    if (!insight) return
    try {
      const { data } = await api.post('/insights/feedback', { feedback: value })
      setInsight(data)
    } catch (_) {}
  }

  function handleDismissInsight() {
    if (!insight) return
    localStorage.setItem('insightDismissed', String(insight.id))
    setInsightDismissed(true)
  }

  // Live clock
  useEffect(() => {
    if (!workDay?.startedAt || workDay?.endedAt) return
    const update = () => {
      const mins = Math.round((Date.now() - new Date(workDay.startedAt)) / 60000)
      setElapsed(`${Math.floor(mins / 60)}h ${mins % 60}m`)
    }
    update()
    const t = setInterval(update, 60000)
    return () => clearInterval(t)
  }, [workDay])

  async function handleFinish() {
    setFinishing(true)
    setFinishError('')
    try {
      await api.post('/workdays/finish')
      logout()
      navigate('/login')
    } catch (err) {
      setFinishError(err.response?.data?.error || 'No se pudo terminar la jornada')
    } finally {
      setFinishing(false)
    }
  }

  // La jornada puede no existir todavía (el GET /workdays/today sigue en vuelo, o
  // falló). Los botones de agregar ya están visibles en ese momento: escribir
  // sobre prev.tasks sin jornada tira y la tarea, que el POST ya creó, se pierde
  // de la pantalla.
  function withTasks(prev, map) {
    if (!prev?.tasks) return prev
    return { ...prev, tasks: map(prev.tasks) }
  }

  function handleAddTask(task) {
    // La hace uno de mis agentes: va a la pestaña Agentes, no a mi foco.
    if (task.isAgentTask) {
      setAgentTasks(prev => [task, ...prev])
      setLaterTab('agentes')
      return
    }
    // Tarea delegada a otra persona: no es mía, no debe aparecer en mi foco de hoy.
    // La respuesta de POST /tasks no trae el `user` (asignado) con avatar incluido
    // (taskInclude solo trae `createdBy`), así que refrescamos /tasks/delegated en
    // vez de armar la fila a mano — aparece ya mismo en Seguimiento, sin recargar.
    if (task.userId && user?.id && task.userId !== user.id) {
      api.get('/tasks/delegated').then(r => setDelegated(r.data)).catch(() => {})
      setSeguimientoTab('DELEGADAS')
      setDelegatedFilter('ALL')
      setLaterTab('seguimiento')
      return
    }
    // Tarea programada a futuro: no va al foco de hoy, va a la sección "Futuras".
    if (task.scheduledFor && workDay && task.scheduledFor > workDay.date) {
      setFuture(prev => [...prev, task].sort((a, b) => (a.scheduledFor > b.scheduledFor ? 1 : -1)))
      setLaterTab('programadas')
      return
    }
    setWorkDay(prev => withTasks(prev, tasks => [...tasks, task]))
  }

  // Adelantar una tarea futura a hoy: sale de "Futuras" y entra al foco del día.
  function handleBringToToday(updated) {
    setFuture(prev => prev.filter(t => t.id !== updated.id))
    setWorkDay(prev => withTasks(prev, tasks => [...tasks, updated]))
  }

  // Programada para otro día ("Programar para otro día" / "Cambiar fecha", o la fecha
  // editada desde el detalle): sale de donde estuviera y queda en Programadas, ordenada.
  // No cambia de pestaña: quien programa varias seguidas sigue en la lista que vaciaba.
  function handleScheduled(updated) {
    const others = t => t.id !== updated.id
    setCarryOver(prev => prev.filter(others))
    setWorkDay(prev => withTasks(prev, tasks => tasks.filter(others)))
    setFuture(prev => [...prev.filter(others), updated].sort((a, b) => (a.scheduledFor > b.scheduledFor ? 1 : -1)))
  }

  function handleUpdateTask(updated) {
    if (!updated.isAgentTask && updated.scheduledFor && workDay && updated.scheduledFor > workDay.date) {
      handleScheduled(updated)
      return
    }
    if (agentTasks.find(t => t.id === updated.id)) {
      setAgentTasks(prev => prev.map(t => t.id === updated.id ? { ...t, ...updated } : t))
      return
    }
    if (carryOver.find(t => t.id === updated.id)) {
      // Si la tarea pasó a la jornada de hoy (se completó, o se re-alojó al quitarle la estrella),
      // sale del carry-over y entra a las tareas del día para que cuente y quede como pendiente de hoy.
      if (updated.status === 'COMPLETED' || updated.workDayId === workDay?.id) {
        setCarryOver(prev => prev.filter(t => t.id !== updated.id))
        setWorkDay(prev => withTasks(prev, tasks => [...tasks, updated]))
      } else {
        setCarryOver(prev => prev.map(t => t.id === updated.id ? updated : t))
      }
      return
    }
    setWorkDay(prev => withTasks(prev, tasks => tasks.map(t => t.id === updated.id ? updated : t)))
  }

  function handleDeleteTask(id, recurrenceId) {
    setAgentTasks(prev => prev.filter(t => t.id !== id && (!recurrenceId || t.recurrenceId !== recurrenceId)))
    // Borrado de serie: quitar todas las instancias de esa recurrencia de todas las listas.
    if (recurrenceId) {
      const keep = t => t.recurrenceId !== recurrenceId
      setCarryOver(prev => prev.filter(keep))
      setFuture(prev => prev.filter(keep))
      setWorkDay(prev => withTasks(prev, tasks => tasks.filter(keep)))
      return
    }
    if (carryOver.find(t => t.id === id)) {
      setCarryOver(prev => prev.filter(t => t.id !== id))
      return
    }
    if (future.find(t => t.id === id)) {
      setFuture(prev => prev.filter(t => t.id !== id))
      return
    }
    setWorkDay(prev => withTasks(prev, tasks => tasks.filter(t => t.id !== id)))
  }

  function handleCommentAdded(taskId, newCount) {
    const update = list => list.map(t =>
      t.id === taskId ? { ...t, _count: { ...t._count, comments: newCount } } : t
    )
    setWorkDay(prev => withTasks(prev, update))
    setCarryOver(prev => update(prev))
    setCompletedHistory(prev => update(prev))
  }

  // Delegar a mi agente / devolverme una tarea: la tarea cambia de lista (y con
  // scope=series, toda la serie) — se recarga la jornada entera en vez de mover a mano.
  function handleAgentHandoff() {
    loadToday()
  }

  // Los agentes trabajan en paralelo y del lado del servidor: refresco liviano de sus
  // tareas cada 30s (solo con la pestaña visible y si hay agentes), para que la franja
  // "Tus agentes trabajando ahora" y la pestaña Agentes no queden congeladas.
  const hasAgents = myAgents.length > 0 || agentTasks.length > 0
  useEffect(() => {
    if (!hasAgents) return
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      api.get('/tasks/agent-queue', { params: { view: 'dashboard' } })
        .then(r => setAgentTasks(r.data))
        .catch(() => {})
    }
    const t = setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh) }
  }, [hasAgents])

  // Programadas: cada serie recurrente una sola vez (su próxima ocurrencia), y las
  // sueltas después. `openSeries` = series desplegadas para ver todas sus fechas.
  const futureGroups = useMemo(() => groupFutureTasks(future), [future])
  const [openSeries, setOpenSeries] = useState(() => new Set())
  const toggleSeries = key => setOpenSeries(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key); else next.add(key)
    return next
  })
  const agentBlockedCount = useMemo(() => agentTasks.filter(t => t.status === 'BLOCKED').length, [agentTasks])
  const agentOpenCount = useMemo(() => agentTasks.filter(t => t.status !== 'COMPLETED').length, [agentTasks])

  function goToAgents() {
    setLaterTab('agentes')
    setTimeout(() => laterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  // Derived state
  const tasks = workDay?.tasks ?? []

  // Tres capas, que son las que ya modela el backend vía Task.isBacklog: el FOCO (lo
  // destacado, lo en curso y lo bloqueado), PARA HOY (lo que salió del depósito: me lo
  // pasé al día, lo creé hoy, o lo empecé y pausé) y el BACKLOG (lo marcado como tal,
  // que el backend no deja iniciar sin pasarlo al día primero). Las programadas a futuro
  // viven en su pestaña (vienen en `future`, no en tasks/carryOver).
  const isStarred = t => (t.starred ?? 0) > 0
  const allMine = useMemo(() =>
    [...tasks, ...carryOver].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    [tasks, carryOver]
  )
  const focusTasks = useMemo(() =>
    allMine.filter(t => t.status === 'COMPLETED' || t.status === 'IN_PROGRESS' || t.status === 'BLOCKED' || isStarred(t)),
    [allMine]
  )
  // Todo lo abierto fuera del foco: pausadas primero (ya tienen trabajo invertido),
  // después pendientes, newest first. De acá salen las dos pestañas.
  const openOutsideFocus = useMemo(() => {
    const open = allMine.filter(t => (t.status === 'PENDING' || t.status === 'PAUSED') && !isStarred(t))
    return [...open.filter(t => t.status === 'PAUSED'), ...open.filter(t => t.status === 'PENDING')]
  }, [allMine])

  // "Para hoy": lo que ya salió del depósito. Incluye lo arrastrado de días anteriores
  // SIN distinguirlo — también es un compromiso asumido, y esconderlo en el Backlog lo
  // manda al lugar que menos se mira. El backend solo deja volver al Backlog una tarea
  // PENDING, así que una pausada se queda acá: ya está empezada.
  // Orden elegido en el selector (pausadas primero siempre; ver orderTodayTasks). También
  // define la sugerencia de NowCard (todayTasks[0]): lo que se ve arriba es lo que se sugiere.
  const todayTasks = useMemo(
    () => orderTodayTasks(openOutsideFocus.filter(t => !t.isBacklog), todaySort),
    [openOutsideFocus, todaySort]
  )
  const allBacklog = useMemo(() => openOutsideFocus.filter(t => t.isBacklog), [openOutsideFocus])

  // Backlog agrupado por proyecto, Contenido primero por publicación más próxima (ver
  // groupBacklogByProject). El "pausadas primero" de allBacklog se mantiene para la
  // sugerencia de NowCard, no para esta lista.
  const backlogByProject = useMemo(() => groupBacklogByProject(allBacklog, backlogSort), [allBacklog, backlogSort])

  // Lo que vence en 2 días o menos (o ya venció) — fecha límite o publicación de
  // Contenido, ver effectiveDueDate: pinta el punto de las pestañas y, si está en el
  // Backlog, levanta un aviso para traerlo a hoy — en el depósito, agrupado por proyecto,
  // algo que vence mañana podía pasar sin que nadie lo viera.
  const todayUrgency = useMemo(() => dueUrgency(todayTasks), [todayTasks])
  const backlogUrgency = useMemo(() => dueUrgency(allBacklog), [allBacklog])
  const [bringingUrgent, setBringingUrgent] = useState(false)

  // De a una, no en paralelo: add-to-today puede crear la jornada de hoy y no conviene
  // que varias llamadas compitan por crearla.
  async function bringUrgentToToday() {
    setBringingUrgent(true)
    let failed = 0
    try {
      for (const t of backlogUrgency.tasks) {
        try {
          const { data } = await api.patch(`/tasks/${t.id}/add-to-today`)
          handleUpdateTask(data)
        } catch { failed++ }
      }
    } finally {
      setBringingUrgent(false)
    }
    if (failed) alert(failed === 1 ? 'No se pudo traer una de las tareas. Probá de nuevo.' : `No se pudieron traer ${failed} tareas. Probá de nuevo.`)
  }

  function goToBacklog() {
    setLaterTab('backlog')
    setTimeout(() => laterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  function toggleBacklogProject(pid) {
    setBacklogOpenProjects(prev => {
      const next = new Set(prev)
      if (next.has(pid)) next.delete(pid); else next.add(pid)
      return next
    })
  }

  const activeTask = useMemo(() => focusTasks.find(t => t.status === 'IN_PROGRESS') ?? null, [focusTasks])

  // Lista de la pestaña activa de Seguimiento (Seguidas / Delegadas)
  const seguimientoSource = seguimientoTab === 'SEGUIDAS' ? followedTasks : delegated

  // Delegadas que vencieron sin completarse: la pregunta "¿lo que encargué llega?".
  const delegatedOverdueCount = useMemo(() => delegated.filter(t => isOverdueOpen(t)).length, [delegated])

  // Cuántas bloqueadas hay entre Seguidas + Delegadas — necesitan atención primero.
  const seguimientoBlockedCount = useMemo(
    () => followedTasks.filter(t => t.status === 'BLOCKED').length + delegated.filter(t => t.status === 'BLOCKED').length,
    [followedTasks, delegated]
  )

  // Cuántas tareas de Seguimiento cambiaron (estado o comentarios) desde que las vi.
  // Una tarea puede estar en las dos listas: se cuenta una vez.
  const seguimientoNewCount = useMemo(() => {
    const ids = new Set()
    for (const t of [...followedTasks, ...delegated]) {
      if (isSeguimientoNew(seguimientoSeen, t)) ids.add(t.id)
    }
    return ids.size
  }, [followedTasks, delegated, seguimientoSeen])

  // Tareas de la pestaña activa, ordenadas por urgencia (bloqueadas primero) y agrupadas por proyecto
  const seguimientoByProject = useMemo(() => {
    const sorted = [...seguimientoSource].sort((a, b) =>
      (SEGUIMIENTO_STATUS_PRIORITY[a.status] ?? 9) - (SEGUIMIENTO_STATUS_PRIORITY[b.status] ?? 9)
    )
    const map = {}
    for (const t of sorted) {
      const pid = t.project.id
      if (!map[pid]) map[pid] = { project: t.project, tasks: [] }
      map[pid].tasks.push(t)
    }
    return Object.values(map)
  }, [seguimientoSource])

  // Estados presentes (para los pills de filtro)
  const seguimientoStatuses = useMemo(() => {
    // 'OVERDUE' no es un estado sino un filtro: las abiertas con la fecha límite pasada.
    const order = ['ALL', 'OVERDUE', 'PENDING', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'COMPLETED']
    const present = new Set(seguimientoSource.map(t => t.status))
    if (seguimientoSource.some(t => isOverdueOpen(t))) present.add('OVERDUE')
    return order.filter(s => s === 'ALL' || present.has(s))
  }, [seguimientoSource])

  // Tareas de la pestaña activa filtradas por estado
  const filteredSeguimientoByProject = useMemo(() => {
    if (delegatedFilter === 'ALL') return seguimientoByProject
    return seguimientoByProject
      .map(g => ({ ...g, tasks: g.tasks.filter(t => delegatedFilter === 'OVERDUE' ? isOverdueOpen(t) : t.status === delegatedFilter) }))
      .filter(g => g.tasks.length > 0)
  }, [seguimientoByProject, delegatedFilter])
  const hasActiveTask = !!activeTask

  // Cuántas Delegadas están completadas — es lo único que el botón "Borrar" bulk
  // toca por default (ver handleBulkRemoveSeguimiento). Excluye avisos de eliminación
  // (status 'DELETED', no 'COMPLETED'; el backend igual los limpia junto con las
  // completadas — ver delegation.controller.js).
  const delegatedCompletedCount = useMemo(
    () => delegated.filter(t => t.status === 'COMPLETED').length,
    [delegated]
  )

  // Visibilidad del botón bulk: en Delegadas sin filtro, solo si hay completadas
  // que borrar (si no, no hay nada que el botón "Borrar completadas" pueda hacer).
  // Con el filtro "Vencida" no hay borrado en bulk: no es un estado que el backend
  // entienda, y lo vencido es justamente lo que hay que seguir mirando.
  const showSeguimientoBulkButton = delegatedFilter === 'OVERDUE'
    ? false
    : seguimientoTab === 'DELEGADAS' && delegatedFilter === 'ALL'
      ? delegatedCompletedCount > 0
      : filteredSeguimientoByProject.length > 0

  // Borrar/dejar de seguir en bulk — mismo botón para ambas pestañas, apunta al endpoint
  // correspondiente (dismiss de Delegadas o unfollow de Seguidas). En Delegadas sin un
  // filtro de estado explícito, el bulk-clear apunta solo a completadas — nunca a las
  // que siguen pendientes/en curso/bloqueadas, que siguen siendo trabajo por hacer.
  async function handleBulkRemoveSeguimiento() {
    setDismissing(true)
    try {
      if (seguimientoTab === 'DELEGADAS') {
        const status = delegatedFilter !== 'ALL' ? delegatedFilter : 'COMPLETED'
        await api.delete(`/tasks/delegated?status=${status}`)
        const { data } = await api.get('/tasks/delegated')
        setDelegated(data)
      } else {
        const params = delegatedFilter !== 'ALL' ? `?status=${delegatedFilter}` : ''
        await api.delete(`/tasks/followed${params}`)
        const { data } = await api.get('/tasks/followed')
        setFollowedTasks(data)
      }
      setDelegatedFilter('ALL')
      setDismissConfirm(false)
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo limpiar la lista. Probá de nuevo.')
    }
    setDismissing(false)
  }

  // Quitar una sola fila — dismiss individual en Delegadas (tarea real o aviso de
  // eliminación, cada uno con su propio endpoint), dejar de seguir en Seguidas.
  async function handleRemoveOneSeguimiento(task) {
    try {
      if (task.__deletedNotice) {
        await api.delete(`/tasks/delegated/notices/${task.id}`)
        setDelegated(prev => prev.filter(t => !(t.__deletedNotice && t.id === task.id)))
      } else if (seguimientoTab === 'DELEGADAS') {
        await api.delete(`/tasks/${task.id}/delegated`)
        setDelegated(prev => prev.filter(t => t.id !== task.id))
      } else {
        await api.delete(`/tasks/${task.id}/follow`)
        setFollowedTasks(prev => prev.filter(t => t.id !== task.id))
      }
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo sacar la tarea de la lista. Probá de nuevo.')
    }
  }

  // Tras seguir/dejar de seguir una tarea desde el modal, refrescar la lista de Seguidas.
  function handleFollowChanged() {
    api.get('/tasks/followed').then(r => setFollowedTasks(r.data)).catch(() => {})
  }

  // Marca una tarea de Seguimiento como vista (firma status+comentarios) para apagar
  // su punto de "novedad" — se llama al abrir su modal de comentarios.
  function markSeguimientoSeen(task) {
    if (!user?.id) return
    const sig = seguimientoSignature(task)
    setSeguimientoSeen(prev => {
      if (prev[task.id] === sig) return prev
      const next = { ...prev, [task.id]: sig }
      try { localStorage.setItem(seguimientoSeenKey(user.id), JSON.stringify(next)) } catch (_) {}
      return next
    })
  }

  function handleSeguimientoTabChange(key) {
    setSeguimientoTab(key)
    setDelegatedFilter('ALL')
    setDismissConfirm(false)
  }

  function handleSeguimientoFilterChange(s) {
    setDelegatedFilter(s)
    setDismissConfirm(false)
  }

  function handleOpenSeguimientoTask(task) {
    markSeguimientoSeen(task)
    setCommentTask(task)
  }

  // Al cerrar el detalle de una tarea de Seguimiento, refresca las listas y la marca vista
  // con su firma fresca: lo que se vio adentro (o un comentario propio) no queda como novedad.
  function handleCloseCommentTask() {
    const closed = commentTask
    setCommentTask(null)
    if (!closed || ![...followedTasks, ...delegated].some(t => t.id === closed.id)) return
    loadSeguimiento().then(([del, fol]) => {
      const fresh = [...(fol ?? []), ...(del ?? [])].find(t => t.id === closed.id && !t.__deletedNotice)
      if (fresh) markSeguimientoSeen(fresh)
    })
  }

  // Inactivity detection
  async function handleAutoPause(idleSince) {
    if (!activeTask) return
    try {
      const { data } = await api.patch(`/tasks/${activeTask.id}/pause`, idleSince ? { idleSince: idleSince.toISOString() } : undefined)
      handleUpdateTask(data)
      localStorage.setItem('autoPaused', String(activeTask.id))
      setAutoPausedTask(data)
    } catch (_) {}
  }

  const { dismiss } = useInactivity({ activeTask, onAutoPause: handleAutoPause })

  function clearAutoPaused() {
    localStorage.removeItem('autoPaused')
    setAutoPausedTask(null)
    dismiss()
  }

  const todayDate = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })

  async function saveCompletedDuration(taskId, mins) {
    try {
      const { data } = await api.patch(`/tasks/${taskId}/duration`, { minutes: mins })
      handleUpdateTask(data)
      setCompletedHistory(prev => prev.map(t => t.id === taskId ? data : t))
    } catch (err) {
      if (err.response?.data?.error) alert(err.response.data.error)
    }
  }

  async function loadCompletedHistory(skip = 0) {
    setCompletedLoading(true)
    try {
      const { data } = await api.get(`/tasks/completed?skip=${skip}&before=${todayDate}`)
      setCompletedHistory(prev => skip === 0 ? data.tasks : [...prev, ...data.tasks])
      setCompletedHasMore(data.hasMore)
      setCompletedSkip(skip + data.tasks.length)
    } finally {
      setCompletedLoading(false)
    }
  }

  function setLaterTab(key) {
    setLaterTabState(key)
    try { localStorage.setItem(LATER_TAB_KEY, key) } catch { /* sin storage */ }
  }

  // El historial de completadas se carga recién la primera vez que se abre esa pestaña.
  useEffect(() => {
    if (laterTab === 'completadas' && completedHistory.length === 0 && !completedLoading && completedSkip === 0) loadCompletedHistory(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laterTab])

  function goToDelegatedOverdue() {
    setLaterTab('seguimiento')
    setSeguimientoTab('DELEGADAS')
    setDelegatedFilter('OVERDUE')
    setTimeout(() => laterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  function goToSeguimiento() {
    setLaterTab('seguimiento')
    setSeguimientoTab(followedTasks.some(t => t.status === 'BLOCKED') ? 'SEGUIDAS' : 'DELEGADAS')
    setDelegatedFilter('BLOCKED')
    setTimeout(() => laterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  async function handleResumeAutoPaused() {
    if (!autoPausedTask) return
    try {
      const { data } = await api.patch(`/tasks/${autoPausedTask.id}/resume`)
      handleUpdateTask(data)
    } catch (err) {
      // Casi siempre: ya hay otra tarea en curso. Se dice en vez de cerrar como si nada.
      alert(err.response?.data?.error || 'No se pudo reanudar la tarea. Probá de nuevo.')
    }
    clearAutoPaused()
  }

  // Secciones del foco
  const { completed, starred, blocked, totalMins } = useMemo(() => {
    const completed  = focusTasks
      .filter(t => t.status === 'COMPLETED')
      .sort((a, b) => new Date(b.completedAt ?? 0) - new Date(a.completedAt ?? 0))
    const starred    = focusTasks.filter(t => isStarred(t) && t.status !== 'COMPLETED' && t.status !== 'IN_PROGRESS')
    const starredIds = new Set(starred.map(t => t.id))
    const blocked    = focusTasks.filter(t => t.status === 'BLOCKED' && !starredIds.has(t.id))
    const totalMins  = completed.reduce((acc, t) => acc + (completedMinutes(t) ?? 0), 0)
    return { completed, starred, blocked, totalMins }
  }, [focusTasks])

  // Lo que completaron hoy sus agentes de IA: es tiempo trabajado del proyecto, así que
  // entra al resumen del día — separado del propio, nunca mezclado en un solo número.
  const { agentDoneCount, agentMins } = useMemo(() => {
    const done = agentTasks.filter(t => t.status === 'COMPLETED')
    return {
      agentDoneCount: done.length,
      agentMins: done.reduce((acc, t) => acc + (completedMinutes(t) ?? 0), 0),
    }
  }, [agentTasks])

  // Destacadas por prioridad (3 = roja primero).
  const starredSorted = useMemo(() => [...starred].sort((a, b) => (b.starred ?? 0) - (a.starred ?? 0)), [starred])

  // Sugerencia de la tarjeta "Ahora" cuando no hay nada en curso: la destacada de mayor
  // prioridad, si no lo primero de "Para hoy" (pausadas antes que pendientes), y recién
  // como último recurso el Backlog — no se mete la mano en el depósito si ya hay una
  // lista armada para hoy.
  const suggestion = activeTask ? null : (starredSorted.find(t => t.status !== 'BLOCKED') ?? todayTasks[0] ?? allBacklog[0] ?? null)

  const dayEnded = !!workDay?.endedAt
  const inFocus = starred.length + blocked.length
  const leftToday = inFocus + todayTasks.length + allBacklog.length
  // onMoveToBacklog NO va acá: se pasa solo en la pestaña "Para hoy". Desde el foco
  // dejaría una tarea destacada y en el depósito a la vez (allBacklog excluye las
  // destacadas, así que quedaría marcada sin aparecer nunca en el Backlog).
  const taskProps = { onUpdate: handleUpdateTask, onDelete: handleDeleteTask, activeTask, onOpenComments: setCommentTask, onDelegated: handleAgentHandoff, onReassigned: handleAgentHandoff, onScheduled: handleScheduled }

  return (
    <RewriteSuggestionsProvider value={rewrites}>
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navbar />
      <OnboardingWizard />

      <main className="max-w-4xl mx-auto px-4 pt-6 sm:pt-10 pb-16">
        {/* Encabezado: saludo + resumen del día en línea + acciones */}
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-6">
          <div className="min-w-0">
            <p className="text-sm text-gray-500 dark:text-gray-400">{todayLabel()}</p>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-gray-900 dark:text-white mt-0.5">
              {greeting()}, {user?.name.split(' ')[0]}
            </h1>
            {workDay && (
              <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500 dark:text-gray-400">
                {!dayEnded && elapsed && <span>Jornada <span className="font-medium text-gray-700 dark:text-gray-200">{elapsed}</span></span>}
                <span>
                  <span className="font-medium text-gray-700 dark:text-gray-200">{completed.length + agentDoneCount}</span> completada{completed.length + agentDoneCount === 1 ? '' : 's'}
                  {agentDoneCount > 0 && <span className="text-gray-400 dark:text-gray-500"> ({completed.length} vos · {agentDoneCount} tus agentes)</span>}
                </span>
                <WorkedTime
                  person={totalMins}
                  agent={agentMins}
                  label="registradas"
                  variant="inline"
                  className="[&>span:first-child]:font-medium [&>span:first-child]:text-gray-700 dark:[&>span:first-child]:text-gray-200"
                />
                {!dayEnded && <span><span className="font-medium text-gray-700 dark:text-gray-200">{inFocus}</span> en foco</span>}
              </p>
            )}
          </div>
          {!dayEnded && (
            <div className="flex items-center gap-2 sm:flex-shrink-0">
              <button
                onClick={() => { setFinishError(''); setFinishOpen(true) }}
                disabled={finishing || !workDay}
                className="px-4 py-2.5 rounded-xl text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
              >
                Terminar jornada
              </button>
              <button
                onClick={() => setShowModal(true)}
                disabled={!workDay}
                title="Nueva tarea (tecla N)"
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold bg-primary-600 hover:bg-primary-700 text-white shadow-sm transition-colors disabled:opacity-50"
              >
                <span className="text-base leading-none">+</span> Agregar tarea
                <kbd className="hidden sm:inline ml-1 text-[10px] font-medium bg-white/20 rounded px-1.5 py-0.5">N</kbd>
              </button>
            </div>
          )}
        </div>

        {workdayError && (
          <div className="mb-6 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl px-4 py-3">
            <p className="text-sm font-semibold text-red-700 dark:text-red-400">No se pudo cargar la jornada</p>
            <p className="text-xs text-red-600 dark:text-red-500 mt-0.5">{workdayError}</p>
            <button onClick={loadToday} className="text-xs text-red-700 dark:text-red-400 underline mt-1 hover:no-underline">Reintentar</button>
          </div>
        )}

        <SetupChecklist />

        {user?.dailyInsightEnabled !== false && workDay && !dayEnded && (
          <DailyInsightBlock
            loading={insightLoading}
            insight={insight}
            dismissed={insightDismissed}
            expanded={insightExpanded}
            onToggleExpanded={() => setInsightExpanded(v => !v)}
            onDismiss={handleDismissInsight}
            cooldown={insightCooldown}
            refreshing={insightRefreshing}
            onRefresh={handleRefreshInsight}
            onFeedback={handleInsightFeedback}
          />
        )}

        {/* Lo que tengo agendado hoy: se auto-gatea (módulo Calendario + acceso + algo
            para hoy). Va acá, sobre "Ahora", porque una reunión con hora fija condiciona
            con qué tarea arranco. */}
        <TodayEventsCard />

        <div className="space-y-6">
          {/* 1. Ahora */}
          {workDay && (
            <NowCard
              activeTask={activeTask}
              suggestion={suggestion}
              dayEnded={dayEnded}
              onUpdate={handleUpdateTask}
              onOpenComments={setCommentTask}
              onAddTask={() => setShowModal(true)}
            />
          )}

          {/* Lo que mis agentes de IA están haciendo en paralelo (compacto, en azul) */}
          <AgentsWorkingStrip tasks={agentTasks} onOpenComments={setCommentTask} onSeeAll={goToAgents} />

          {/* Aviso: algo que delegué o sigo está bloqueado (antes quedaba escondido en un acordeón cerrado) */}
          {seguimientoBlockedCount > 0 && (
            <button onClick={goToSeguimiento}
              className="w-full flex items-center gap-3 text-left rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-900/20 px-4 py-3 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors">
              <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
              <span className="text-sm text-red-800 dark:text-red-300 flex-1">
                {seguimientoBlockedCount === 1 ? 'Una tarea que delegaste o seguís está bloqueada' : `${seguimientoBlockedCount} tareas que delegaste o seguís están bloqueadas`}
              </span>
              <span className="text-sm font-semibold text-red-700 dark:text-red-300">Ver →</span>
            </button>
          )}

          {/* Aviso: algo que delegué venció sin completarse */}
          {delegatedOverdueCount > 0 && (
            <button onClick={goToDelegatedOverdue}
              className="w-full flex items-center gap-3 text-left rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-900/20 px-4 py-3 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors">
              <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
              <span className="text-sm text-red-800 dark:text-red-300 flex-1">
                {delegatedOverdueCount === 1 ? 'Una tarea que delegaste venció sin completarse' : `${delegatedOverdueCount} tareas que delegaste vencieron sin completarse`}
              </span>
              <span className="text-sm font-semibold text-red-700 dark:text-red-300">Ver →</span>
            </button>
          )}

          {/* Aviso: un agente se trabó y pide ayuda (la tarea sigue a mi nombre) */}
          {agentBlockedCount > 0 && (
            <button onClick={goToAgents}
              className="w-full flex items-center gap-3 text-left rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-900/20 px-4 py-3 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors">
              <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
              <span className="text-sm text-red-800 dark:text-red-300 flex-1">
                {agentBlockedCount === 1 ? 'Tu agente se trabó en una tarea y necesita tu ayuda' : `Tus agentes se trabaron en ${agentBlockedCount} tareas y necesitan tu ayuda`}
              </span>
              <span className="text-sm font-semibold text-red-700 dark:text-red-300">Ver →</span>
            </button>
          )}

          {/* Aviso: algo que vence en 2 días o menos (fecha límite o publicación) y sigue en el Backlog */}
          {backlogUrgency.tasks.length > 0 && (() => {
            const n = backlogUrgency.tasks.length
            const red = backlogUrgency.level === 'red'
            // Si son todas piezas de Contenido sin fecha límite propia, se nombran como
            // piezas ("publica…"); si hay alguna con dueDate, como tareas ("vence…").
            const allContent = backlogUrgency.content === n
            const firstTask = backlogUrgency.tasks[0]
            const firstInfo = n === 1 ? fmtDueDate(effectiveDueDate(firstTask)) : null
            return (
              <div className={`w-full flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-3 ${red
                ? 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-900/20'
                : 'border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-900/20'}`}>
                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${red ? 'bg-red-500' : 'bg-orange-500'}`} />
                <span className={`text-sm flex-1 min-w-[12rem] ${red ? 'text-red-800 dark:text-red-300' : 'text-orange-800 dark:text-orange-300'}`}>
                  {n === 1
                    ? (allContent
                        ? `Una pieza de Contenido ${firstInfo.text.replace(/^vence/, 'publica').replace(/^venció/, 'se publicaba')} y sigue en el Backlog`
                        : `Una tarea ${firstInfo.text} y sigue en el Backlog`)
                    : allContent
                      ? `${n} piezas de Contenido publican en 2 días o menos${backlogUrgency.urgent ? ' (o ya se pasaron)' : ''} y siguen en el Backlog`
                      : `${n} tareas vencen en 2 días o menos${backlogUrgency.urgent ? ' (o ya vencieron)' : ''} y siguen en el Backlog`}
                </span>
                <span className="flex items-center gap-3">
                  <button type="button" onClick={goToBacklog}
                    className={`text-sm font-medium hover:underline ${red ? 'text-red-700 dark:text-red-300' : 'text-orange-700 dark:text-orange-300'}`}>
                    Ver
                  </button>
                  <button type="button" onClick={bringUrgentToToday} disabled={bringingUrgent}
                    className={`text-sm font-semibold rounded-lg px-3 py-1.5 text-white disabled:opacity-50 ${red ? 'bg-red-600 hover:bg-red-700' : 'bg-orange-600 hover:bg-orange-700'}`}>
                    {bringingUrgent ? 'Trayendo…' : 'Traer a hoy'}
                  </button>
                </span>
              </div>
            )
          })()}

          {/* 2. Foco del día (destacadas) */}
          {starredSorted.length > 0 && (
            <TaskSection title="Foco del día" count={starredSorted.length} hint="Tus destacadas, de mayor a menor prioridad">
              {starredSorted.map(t => <TaskCard key={t.id} task={t} {...taskProps} />)}
            </TaskSection>
          )}

          {/* 3. Bloqueadas */}
          {blocked.length > 0 && (
            <TaskSection title="Bloqueadas" count={blocked.length} tone="danger">
              {blocked.map(t => <TaskCard key={t.id} task={t} {...taskProps} />)}
            </TaskSection>
          )}

          {/* 5. Más tarde: Para hoy / Backlog / Seguimiento / Programadas / Completadas */}
          <div ref={laterRef} className="scroll-mt-20 pt-2">
            <LaterTabs
              value={laterTab}
              onChange={setLaterTab}
              tabs={[
                { key: 'hoy', label: 'Para hoy', count: todayTasks.length, alert: todayUrgency.level,
                  alertLabel: todayUrgency.level ? 'Hay tareas que vencen pronto' : undefined },
                { key: 'backlog', label: 'Backlog', count: allBacklog.length, alert: backlogUrgency.level,
                  alertLabel: backlogUrgency.level ? 'Hay tareas que vencen pronto' : undefined },
                { key: 'programadas', label: 'Programadas', count: futureGroups.series.length + futureGroups.single.length },
                // Solo si tengo agentes conectados o alguno tiene tareas (ej. tokens ya revocados).
                ...(myAgents.length > 0 || agentTasks.length > 0
                  ? [{ key: 'agentes', label: 'Agentes', count: agentOpenCount, alert: agentBlockedCount > 0 }]
                  : []),
                { key: 'seguimiento', label: 'Seguimiento', count: followedTasks.length + delegated.length, alert: seguimientoBlockedCount > 0,
                  badge: seguimientoNewCount > 0 ? `${seguimientoNewCount} ${seguimientoNewCount === 1 ? 'nueva' : 'nuevas'}` : null },
                { key: 'completadas', label: 'Completadas', count: completed.length, countLabel: completed.length ? `${completed.length} hoy` : null },
              ]}
            />

            <div className="mt-3">
              {laterTab === 'hoy' && (
                todayTasks.length === 0 ? (
                  <p className="text-sm text-gray-400 dark:text-gray-500 px-1 py-6 text-center">
                    Tu lista de hoy está vacía. Pasá desde el Backlog lo que vas a hacer, o destacá hasta 3 cosas como foco del día.
                  </p>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3 px-1">
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Lo que te pasaste al día y lo que empezaste y pausaste. Iniciá cuando quieras, o devolvé al Backlog lo que no va a entrar, desde el menú ⋯.
                      </p>
                      <HowToButton topic="dashboard.hoy" />
                    </div>
                    <div className="flex items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400">
                      <span>Ordenar:</span>
                      <div role="group" aria-label="Ordenar la lista de hoy" className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5 bg-white dark:bg-gray-800">
                        {TODAY_SORT_OPTIONS.map(o => (
                          <button key={o.key} type="button" onClick={() => setTodaySort(o.key)} aria-pressed={todaySort === o.key}
                            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${todaySort === o.key
                              ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white'
                              : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'}`}>
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/70">
                      {todayTasks.map(t => (
                        <TaskCard key={t.id} task={t} {...taskProps} onMoveToBacklog={handleUpdateTask} />
                      ))}
                    </div>
                  </div>
                )
              )}

              {laterTab === 'backlog' && (
                allBacklog.length === 0 ? (
                  <p className="text-sm text-gray-400 dark:text-gray-500 px-1 py-6 text-center">Tu Backlog está vacío: no te queda nada guardado para más adelante.</p>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3 px-1">
                      <p className="text-xs text-gray-500 dark:text-gray-400">Tu depósito: lo que guardaste para más adelante. Iniciá directo lo que vayas a hacer ahora, pasalo a hoy desde el menú ⋯ para hacerlo más tarde, o destacalo con la estrella.</p>
                      <HowToButton topic="dashboard.backlog" />
                    </div>
                    <div className="flex items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400">
                      <span>Ordenar por creación:</span>
                      <div role="group" aria-label="Ordenar por fecha de creación" className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5 bg-white dark:bg-gray-800">
                        {[{ key: 'desc', label: 'Más nuevas' }, { key: 'asc', label: 'Más antiguas' }].map(o => (
                          <button key={o.key} type="button" onClick={() => setBacklogSort(o.key)} aria-pressed={backlogSort === o.key}
                            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${backlogSort === o.key
                              ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white'
                              : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'}`}>
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {backlogByProject.map(({ project, tasks: projectTasks }) => {
                      const isOpen = !backlogOpenProjects.has(project.id) // el set guarda los proyectos COLAPSADOS: abiertos por defecto
                      return (
                        <div key={project.id} className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 overflow-hidden">
                          <button onClick={() => toggleBacklogProject(project.id)}
                            className="w-full flex items-center justify-between px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors">
                            <span className="flex items-center gap-2">
                              <svg viewBox="0 0 20 20" fill="currentColor" className={`w-3.5 h-3.5 text-gray-400 transition-transform ${isOpen ? 'rotate-90' : ''}`}><path fillRule="evenodd" d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z" clipRule="evenodd" /></svg>
                              <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{project.name}</span>
                            </span>
                            <span className="text-xs text-gray-400">{projectTasks.length}</span>
                          </button>
                          {isOpen && (
                            <div className="divide-y divide-gray-100 dark:divide-gray-700/70 border-t border-gray-100 dark:border-gray-700/70">
                              {projectTasks.map(t => (
                                <TaskCard key={t.id} task={t} {...taskProps} onAddToToday={handleUpdateTask} />
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              )}

              {laterTab === 'seguimiento' && (
                (followedTasks.length === 0 && delegated.length === 0) ? (
                  <p className="text-sm text-gray-400 dark:text-gray-500 px-1 py-6 text-center">Cuando delegues una tarea o sigas una ajena, vas a ver acá cómo avanza.</p>
                ) : (
                  <SeguimientoSection
                    embedded
                    followedTasks={followedTasks}
                    delegated={delegated}
                    seguimientoBlockedCount={seguimientoBlockedCount}
                    seguimientoTab={seguimientoTab}
                    onChangeTab={handleSeguimientoTabChange}
                    delegatedFilter={delegatedFilter}
                    onChangeFilter={handleSeguimientoFilterChange}
                    dismissConfirm={dismissConfirm}
                    setDismissConfirm={setDismissConfirm}
                    dismissing={dismissing}
                    onBulkRemove={handleBulkRemoveSeguimiento}
                    showBulkButton={showSeguimientoBulkButton}
                    delegatedCompletedCount={delegatedCompletedCount}
                    seguimientoStatuses={seguimientoStatuses}
                    filteredSeguimientoByProject={filteredSeguimientoByProject}
                    seguimientoSeen={seguimientoSeen}
                    onOpenTask={handleOpenSeguimientoTask}
                    onRemoveOne={handleRemoveOneSeguimiento}
                  />
                )
              )}

              {laterTab === 'programadas' && (
                future.length === 0 ? (
                  <p className="text-sm text-gray-400 dark:text-gray-500 px-1 py-6 text-center">No tenés tareas programadas. Al crear una tarea podés elegir que aparezca en una fecha futura.</p>
                ) : (
                  <div className="space-y-5">
                    {futureGroups.series.length > 0 && (
                      <section>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 px-1 mb-2">Recurrentes</h3>
                        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/70">
                          {futureGroups.series.map(s => {
                            const rest = s.tasks.slice(1)
                            const open = openSeries.has(s.key)
                            return (
                              <div key={s.key}>
                                <TaskCard task={s.next} seriesLabel={s.label} onUpdate={handleUpdateTask} onDelete={handleDeleteTask} future onBringToToday={handleBringToToday} onScheduled={handleScheduled} onOpenComments={setCommentTask} onDelegated={handleAgentHandoff} onReassigned={handleAgentHandoff} />
                                {rest.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleSeries(s.key)}
                                    aria-expanded={open}
                                    className="ml-12 -mt-1.5 mb-2.5 text-xs font-medium text-indigo-600 dark:text-indigo-300 hover:underline"
                                  >
                                    {open ? 'Ocultar las demás fechas' : `Ver ${rest.length === 1 ? 'la otra fecha programada' : `las otras ${rest.length} fechas programadas`}`}
                                  </button>
                                )}
                                {open && rest.length > 0 && (
                                  <div className="bg-gray-50/70 dark:bg-gray-900/30 divide-y divide-gray-100 dark:divide-gray-700/70 border-t border-gray-100 dark:border-gray-700/70">
                                    {rest.map(t => (
                                      <TaskCard key={t.id} task={t} onUpdate={handleUpdateTask} onDelete={handleDeleteTask} future onBringToToday={handleBringToToday} onScheduled={handleScheduled} onOpenComments={setCommentTask} onDelegated={handleAgentHandoff} onReassigned={handleAgentHandoff} />
                                    ))}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      </section>
                    )}
                    {futureGroups.single.length > 0 && (
                      <section>
                        {futureGroups.series.length > 0 && (
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 px-1 mb-2">Programadas</h3>
                        )}
                        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/70">
                          {futureGroups.single.map(t => (
                            <TaskCard key={t.id} task={t} onUpdate={handleUpdateTask} onDelete={handleDeleteTask} future onBringToToday={handleBringToToday} onScheduled={handleScheduled} onOpenComments={setCommentTask} onDelegated={handleAgentHandoff} onReassigned={handleAgentHandoff} />
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                )
              )}

              {laterTab === 'agentes' && (
                <AgentTasksPanel
                  tasks={agentTasks}
                  today={workDay?.date ?? todayDate}
                  hasAgents={myAgents.length > 0}
                  onChanged={handleUpdateTask}
                  onReturned={handleAgentHandoff}
                  onOpenComments={setCommentTask}
                />
              )}

              {laterTab === 'completadas' && (
                <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200/80 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/70">
                  {completed.length === 0 && completedHistory.length === 0 && !completedLoading && (
                    <p className="text-sm text-gray-400 text-center py-6">Todavía no completaste tareas.</p>
                  )}
                  {completed.map(t => (
                    <CompletedTaskRow key={t.id} task={t} variant="today" onOpenComments={setCommentTask} onSaveDuration={saveCompletedDuration} />
                  ))}
                  {completedHistory.map(t => (
                    <CompletedTaskRow key={t.id} task={t} variant="history" onOpenComments={setCommentTask} onSaveDuration={saveCompletedDuration} />
                  ))}
                  {completedLoading && <LoadingSpinner size="sm" className="py-4" />}
                  {completedHasMore && !completedLoading && (
                    <button onClick={() => loadCompletedHistory(completedSkip)}
                      className="w-full py-3 text-sm text-primary-600 dark:text-primary-400 hover:text-primary-700 font-medium transition-colors">
                      Cargar más
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      {showModal && <AddTaskModal onAdd={handleAddTask} onClose={() => setShowModal(false)} />}

      <ConfirmModal
        open={finishOpen}
        title="¿Terminar la jornada?"
        message={`${finishError ? `${finishError}\n\n` : ''}Hoy completaste ${completed.length} tarea${completed.length === 1 ? '' : 's'} y registraste ${fmtMins(totalMins)}.${agentMins > 0 ? `\nTus agentes de IA sumaron ${fmtMins(agentMins)} en ${agentDoneCount} tarea${agentDoneCount === 1 ? '' : 's'}.` : ''}${leftToday === 1 ? '\nLa que queda pendiente pasa a mañana.' : leftToday > 1 ? `\nLas ${leftToday} que quedan pendientes pasan a mañana.` : ''}${activeTask ? '\nLa tarea en curso se va a pausar.' : ''}\n\nSe cierra tu sesión.`}
        confirmLabel="Terminar jornada"
        danger={false}
        loading={finishing}
        onConfirm={handleFinish}
        onCancel={() => setFinishOpen(false)}
      />

      {commentTask && (
        <TaskCommentsModal
          task={commentTask}
          onClose={handleCloseCommentTask}
          onCommentAdded={count => handleCommentAdded(commentTask.id, count)}
          onTaskEdited={updated => {
            handleUpdateTask(updated)
            setCompletedHistory(prev => prev.map(t => t.id === updated.id ? { ...t, ...updated } : t))
            // Seguimiento: la fecha límite de una delegada cambiada desde el detalle tiene
            // que mover el aviso "venció sin completarse" sin esperar al refresco de 60s.
            setDelegated(prev => prev.map(t => t.id === updated.id ? { ...t, ...updated } : t))
            setFollowedTasks(prev => prev.map(t => t.id === updated.id ? { ...t, ...updated } : t))
            setCommentTask(updated)
          }}
          onTaskDeleted={id => { handleDeleteTask(id); setCompletedHistory(prev => prev.filter(t => t.id !== id)); setDelegated(prev => prev.filter(t => t.id !== id)); setFollowedTasks(prev => prev.filter(t => t.id !== id)) }}
          onFollowChanged={handleFollowChanged}
        />
      )}

      <InactivityModal
        phase={autoPausedTask ? 'auto_paused' : null}
        taskDescription={autoPausedTask?.description}
        onDismiss={clearAutoPaused}
        onResume={handleResumeAutoPaused}
      />
    </div>
    </RewriteSuggestionsProvider>
  )
}
