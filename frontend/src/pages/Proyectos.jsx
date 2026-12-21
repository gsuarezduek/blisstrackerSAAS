import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import Navbar from '../components/Navbar'
import LoadingSpinner from '../components/LoadingSpinner'
import api from '../api/client'
import { useAuth } from '../context/AuthContext'
import { AvatarStack } from './project-detail/ui'
import { FolderOpen, Plus, Lock, ChevronDown, LayoutGrid, List } from 'lucide-react'
import { Icon } from '../components/ui/Icon'
import AgentAvatar from '../components/ui/AgentAvatar'
import NewProjectModal from '../components/NewProjectModal'
import { matchesSearch } from '../utils/textSearch'
import { notifyProjectStarChanged } from '../hooks/useStarredProjects'
import {
  SORT_CHOICES, SORT_KEYS, sortProjects, openCount, openBreakdown, activityInfo,
} from '../utils/projectsView'

// ─── Iconos de integraciones ─────────────────────────────────────────────────

function IconGA() {
  return (
    <svg viewBox="0 0 20 18" className="w-3.5 h-3.5" aria-label="Google Analytics">
      <rect x="0" y="10" width="5" height="8" rx="1" fill="#E8710A"/>
      <rect x="7.5" y="5" width="5" height="13" rx="1" fill="#E8710A"/>
      <rect x="15" y="0" width="5" height="18" rx="1" fill="#E8710A"/>
    </svg>
  )
}

function IconGSC() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" aria-label="Search Console">
      <circle cx="8.5" cy="8.5" r="5.5" stroke="#1A73E8" strokeWidth="2"/>
      <line x1="12.5" y1="12.5" x2="18" y2="18" stroke="#1A73E8" strokeWidth="2" strokeLinecap="round"/>
      <line x1="6" y1="8.5" x2="11" y2="8.5" stroke="#1A73E8" strokeWidth="1.5" strokeLinecap="round"/>
      <line x1="8.5" y1="6" x2="8.5" y2="11" stroke="#1A73E8" strokeWidth="1.5" strokeLinecap="round"/>
    </svg>
  )
}

function IconInstagram() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" aria-label="Instagram">
      <defs>
        <linearGradient id="ig-grad" x1="0" y1="20" x2="20" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FCAF45"/>
          <stop offset="40%" stopColor="#E1306C"/>
          <stop offset="100%" stopColor="#833AB4"/>
        </linearGradient>
      </defs>
      <rect width="20" height="20" rx="5" fill="url(#ig-grad)"/>
      <circle cx="10" cy="10" r="3.5" stroke="white" strokeWidth="1.5" fill="none"/>
      <circle cx="14.5" cy="5.5" r="1" fill="white"/>
    </svg>
  )
}

function IconMetaAds() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" aria-label="Meta Ads">
      <rect width="20" height="20" rx="5" fill="#1877F2"/>
      <path d="M11.5 17v-6.5H13l.3-2H11.5V7.2c0-.6.2-1.2 1-1.2h1.3V4s-.9-.1-1.8-.1C10.1 3.9 9 5.2 9 7.2v1.3H7v2H9V17h2.5z" fill="white"/>
    </svg>
  )
}

function IconTikTok() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" aria-label="TikTok">
      <rect width="20" height="20" rx="5" fill="#010101"/>
      <path d="M14.5 4.8a3.5 3.5 0 01-2.3-.9v5.9a3.2 3.2 0 11-2.5-3.1v2a1.2 1.2 0 101.2 1.2V3h2c.2 1.1 1 2 1.6 1.8z" fill="white"/>
    </svg>
  )
}

function IconGoogleAds() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" aria-label="Google Ads">
      <circle cx="10" cy="10" r="9" fill="#4285F4"/>
      <path d="M13.5 10.2H10v1.8h2a2.5 2.5 0 01-2.5 2 3 3 0 110-6c.8 0 1.5.3 2 .8l1.3-1.3A5 5 0 105 10a5 5 0 007.5 4.3l1-1.4a3 3 0 00.5-1 3.1 3.1 0 00.05-1.4l-.55.7z" fill="white"/>
    </svg>
  )
}

function IconChatGptAds() {
  return (
    <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" aria-label="ChatGPT Ads">
      <rect width="20" height="20" rx="5" fill="#0d0d0d"/>
      <path d="M10 4l1.1 3.1L14 8.2l-2.9 1.1L10 12.4 8.9 9.3 6 8.2l2.9-1.1L10 4zm4 7l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6.6-1.6z" fill="#10A37F"/>
    </svg>
  )
}

const INTEGRATION_ICONS = {
  google_analytics:    { Icon: IconGA,         label: 'Google Analytics' },
  google_search_console: { Icon: IconGSC,      label: 'Search Console' },
  instagram:           { Icon: IconInstagram,  label: 'Instagram' },
  meta_ads:            { Icon: IconMetaAds,    label: 'Meta Ads' },
  tiktok:              { Icon: IconTikTok,     label: 'TikTok' },
  google_ads:          { Icon: IconGoogleAds,  label: 'Google Ads' },
  chatgpt_ads:         { Icon: IconChatGptAds, label: 'ChatGPT Ads' },
}

// Una tarjeta o fila es un <Link> de verdad (y no un div con onClick): así se puede
// abrir en otra pestaña con Cmd/Ctrl+clic o el botón del medio, y se llega con Tab.
const projectHref = p => `/proyectos/${encodeURIComponent(p.name)}`

// Select compacto de la barra de herramientas; resaltado cuando filtra algo.
function ToolbarSelect({ value, onChange, active = false, label, children }) {
  return (
    <div className="relative min-w-0">
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        aria-label={label}
        className={`pl-3 pr-8 py-2 text-sm font-medium rounded-xl border appearance-none cursor-pointer truncate transition-colors focus:outline-none focus:ring-2 focus:ring-primary-500 ${
          active
            ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-300 dark:border-primary-700 text-primary-700 dark:text-primary-300'
            : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:border-gray-400'
        }`}
      >
        {children}
      </select>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
        className="w-4 h-4 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">
        <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
      </svg>
    </div>
  )
}

function StarButton({ project, onToggle }) {
  return (
    <button
      type="button"
      onClick={e => { e.preventDefault(); e.stopPropagation(); onToggle(project) }}
      title={project.starred ? 'Quitar de destacados' : 'Destacar proyecto'}
      aria-label={project.starred ? 'Quitar de destacados' : 'Destacar proyecto'}
      aria-pressed={!!project.starred}
      className="flex-shrink-0 -m-1 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
    >
      {project.starred ? (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 text-yellow-400">
          <path fillRule="evenodd" d="M10.788 3.21c.448-1.077 1.976-1.077 2.424 0l2.082 5.007 5.404.433c1.164.093 1.636 1.545.749 2.305l-4.117 3.527 1.257 5.273c.271 1.136-.964 2.033-1.96 1.425L12 18.354 7.373 21.18c-.996.608-2.231-.29-1.96-1.425l1.257-5.273-4.117-3.527c-.887-.76-.415-2.212.749-2.305l5.404-.433 2.082-5.006z" clipRule="evenodd" />
        </svg>
      ) : (
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.7} stroke="currentColor" className="w-5 h-5 text-gray-300 dark:text-gray-500 hover:text-yellow-400">
          <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.562.562 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5Z" />
        </svg>
      )}
    </button>
  )
}

// Íconos de las integraciones de Marketing. Con el módulo apagado en la cuenta (ver
// concepto "Secciones por proyecto (Marketing, Contenido, Briefs)") no se muestran,
// aunque hayan quedado conectadas de antes.
function Integrations({ project }) {
  const types = project.marketingEnabled === false ? [] : (project.integrations ?? []).map(i => i.type)
  const shown = types.map(t => [t, INTEGRATION_ICONS[t]]).filter(([, cfg]) => cfg)
  if (shown.length === 0) return null
  return (
    <div className="flex items-center gap-1 flex-shrink-0">
      {shown.map(([type, { Icon: Glyph, label }]) => (
        <span key={type} title={label} className="flex items-center justify-center w-5 h-5 rounded bg-gray-50 dark:bg-gray-700">
          <Glyph />
        </span>
      ))}
    </div>
  )
}

// Equipo: personas y, al lado, los agentes de IA del proyecto (que antes no aparecían).
function Team({ project, max = 4 }) {
  const people = (project.members ?? []).map(pm => pm.user)
  const agents = (project.agents ?? []).map(pa => pa.agent).filter(Boolean)
  if (people.length === 0 && agents.length === 0) {
    return <span className="text-xs text-gray-400 dark:text-gray-500">Sin equipo</span>
  }
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      {people.length > 0 && <AvatarStack users={people} max={max} size="xs" />}
      {agents.length > 0 && (
        <div className="flex items-center -space-x-1.5" title={agents.map(a => a.label).join(', ')}>
          {agents.slice(0, 2).map(a => (
            <AgentAvatar key={a.id} agent={a} size="xs" className="ring-2 ring-white dark:ring-gray-800" />
          ))}
          {agents.length > 2 && (
            <span className="pl-2.5 text-[11px] font-medium text-gray-500 dark:text-gray-400">+{agents.length - 2}</span>
          )}
        </div>
      )}
    </div>
  )
}

function ActivityText({ project, className = '' }) {
  const a = activityInfo(project.lastActivityAt)
  return (
    <span
      className={`text-xs whitespace-nowrap ${a.stale ? 'text-amber-600 dark:text-amber-400' : 'text-gray-400 dark:text-gray-500'} ${className}`}
      title={a.none ? 'Todavía no se creó ninguna tarea en este proyecto' : 'Última tarea creada en el proyecto'}
    >
      {a.none ? a.label : a.stale ? `Sin movimiento · ${a.label}` : `Actividad ${a.label}`}
    </span>
  )
}

function BlockedBadge({ n }) {
  if (!n) return null
  return (
    <span className="flex-shrink-0 inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">
      <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
      {n} {n === 1 ? 'bloqueada' : 'bloqueadas'}
    </span>
  )
}

function Stat({ value, label, tone, title }) {
  return (
    <div className="min-w-0" title={title}>
      <p className={`text-lg font-semibold tabular-nums leading-tight ${value > 0 ? tone : 'text-gray-300 dark:text-gray-600'}`}>{value}</p>
      <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
    </div>
  )
}

// Proyecto privado del que no soy equipo ni admin (ver concepto "Proyectos privados"):
// el backend ya recorta la fila a lo mínimo — nombre visible, nada de contenido.
function LockedNote() {
  return <p className="text-xs text-gray-400 dark:text-gray-500">Proyecto privado — no sos parte de su equipo.</p>
}

function ProjectCard({ p, onToggleStar }) {
  if (p.locked) {
    return (
      <Link
        to={projectHref(p)}
        className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-5 flex flex-col gap-2 hover:border-gray-300 dark:hover:border-gray-600 transition-colors opacity-70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Icon as={Lock} size={16} className="text-gray-400 dark:text-gray-500 flex-shrink-0" />
          <h3 className="font-bold text-gray-700 dark:text-gray-300 text-lg leading-tight truncate">{p.name}</h3>
        </div>
        <LockedNote />
      </Link>
    )
  }

  const counts   = p.taskCounts ?? {}
  const services = (p.services ?? []).map(ps => ps.service.name)

  return (
    <Link
      to={projectHref(p)}
      className="group bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-5 flex flex-col gap-4 hover:shadow-md hover:border-primary-300 dark:hover:border-primary-700 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
    >
      {/* Nombre (+ candado si es privado) · bloqueadas a la derecha */}
      <div className="min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <StarButton project={p} onToggle={onToggleStar} />
          <h3 className="font-bold text-gray-900 dark:text-white text-lg leading-tight truncate group-hover:text-primary-600 dark:group-hover:text-primary-400 transition-colors">
            {p.name}
          </h3>
          {p.isPrivate && (
            <span title="Proyecto privado: solo lo ve su equipo y los admins" className="flex-shrink-0 text-gray-400 dark:text-gray-500">
              <Icon as={Lock} size={14} />
            </span>
          )}
          <span className="ml-auto" />
          <BlockedBadge n={counts.BLOCKED} />
        </div>
        {/* Servicios + integraciones en una línea, debajo del nombre */}
        <div className="flex items-center gap-2 mt-1.5 pl-7 min-h-[20px]">
          <span className="text-xs text-gray-500 dark:text-gray-400 truncate flex-1 min-w-0" title={services.join(', ')}>
            {services.length > 0 ? services.join(' · ') : <span className="text-gray-300 dark:text-gray-600">Sin servicios</span>}
          </span>
          <Integrations project={p} />
        </div>
      </div>

      {/* Tres números, en vez de hasta cinco píldoras de colores. Pausadas y bloqueadas
          entran en "abiertas" (el desglose está en el tooltip); las bloqueadas además
          tienen su aviso rojo arriba. */}
      <div className="grid grid-cols-3 gap-2">
        <Stat value={counts.IN_PROGRESS ?? 0} label="en curso" tone="text-primary-600 dark:text-primary-400" />
        <Stat value={openCount(counts)} label="abiertas" tone="text-gray-900 dark:text-white" title={openBreakdown(counts) || undefined} />
        <Stat value={counts.COMPLETED_WEEK ?? 0} label="hechas esta semana" tone="text-green-600 dark:text-green-400" />
      </div>

      {/* Pie: equipo · última actividad */}
      <div className="mt-auto flex items-center justify-between gap-3 pt-3 border-t border-gray-100 dark:border-gray-700">
        <Team project={p} />
        <ActivityText project={p} />
      </div>
    </Link>
  )
}

// Vista de lista: para workspaces con muchas cuentas, una fila por proyecto con las
// mismas columnas de números, comparables de un vistazo.
const ROW_GRID = 'md:grid md:grid-cols-[minmax(0,2.4fr)_minmax(0,1.2fr)_4.5rem_4.5rem_5.5rem_4.5rem_9.5rem] md:items-center md:gap-3'

function ListHeader() {
  return (
    <div className={`hidden ${ROW_GRID} px-4 pb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500`}>
      <span>Proyecto</span>
      <span>Equipo</span>
      <span className="text-right">En curso</span>
      <span className="text-right">Abiertas</span>
      <span className="text-right">Bloqueadas</span>
      <span className="text-right" title="Completadas desde el lunes">Semana</span>
      <span className="text-right">Actividad</span>
    </div>
  )
}

function Num({ value, tone }) {
  return (
    <span className={`hidden md:block text-right text-sm tabular-nums ${value > 0 ? tone : 'text-gray-300 dark:text-gray-600'}`}>{value}</span>
  )
}

function ProjectRow({ p, onToggleStar }) {
  const counts = p.taskCounts ?? {}
  const services = (p.services ?? []).map(ps => ps.service.name)
  return (
    <li>
      <Link
        to={projectHref(p)}
        className={`group block px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors focus:outline-none focus-visible:bg-gray-50 dark:focus-visible:bg-gray-700/40 ${ROW_GRID} ${p.locked ? 'opacity-70' : ''}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {p.locked
            ? <Icon as={Lock} size={16} className="text-gray-400 dark:text-gray-500 flex-shrink-0" />
            : <StarButton project={p} onToggle={onToggleStar} />}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`font-semibold truncate ${p.locked ? 'text-gray-600 dark:text-gray-400' : 'text-gray-900 dark:text-white group-hover:text-primary-600 dark:group-hover:text-primary-400'}`}>
                {p.name}
              </span>
              {!p.locked && p.isPrivate && <Icon as={Lock} size={12} className="text-gray-400 dark:text-gray-500 flex-shrink-0" />}
            </div>
            {p.locked
              ? <LockedNote />
              : (
                <p className="text-xs text-gray-500 dark:text-gray-400 truncate" title={services.join(', ')}>
                  {services.join(' · ') || <span className="text-gray-300 dark:text-gray-600">Sin servicios</span>}
                </p>
              )}
            {/* En mobile las columnas no entran: resumen en una línea. */}
            {!p.locked && (
              <p className="md:hidden text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {counts.IN_PROGRESS ?? 0} en curso · {openCount(counts)} abiertas
                {counts.BLOCKED > 0 && <span className="text-red-600 dark:text-red-400"> · {counts.BLOCKED} bloqueadas</span>}
              </p>
            )}
          </div>
        </div>
        {p.locked ? <span className="hidden md:block md:col-span-6" /> : (
          <>
            <div className="hidden md:block min-w-0"><Team project={p} max={3} /></div>
            <Num value={counts.IN_PROGRESS ?? 0} tone="text-primary-600 dark:text-primary-400 font-semibold" />
            <Num value={openCount(counts)} tone="text-gray-800 dark:text-gray-200" />
            <Num value={counts.BLOCKED ?? 0} tone="text-red-600 dark:text-red-400 font-semibold" />
            <Num value={counts.COMPLETED_WEEK ?? 0} tone="text-green-600 dark:text-green-400" />
            <ActivityText project={p} className="hidden md:block text-right" />
          </>
        )}
      </Link>
    </li>
  )
}

const LS_SCOPE = 'bliss_projects_scope'
const LS_VIEW  = 'bliss_projects_view'
const LS_SORT  = 'bliss_projects_sort'

function readLS(key, allowed, fallback) {
  try {
    const v = localStorage.getItem(key)
    return allowed.includes(v) ? v : fallback
  } catch { return fallback }
}
function writeLS(key, value) {
  try { localStorage.setItem(key, value) } catch { /* modo privado */ }
}

export default function Proyectos() {
  const { user } = useAuth()
  const navigate       = useNavigate()
  const [projects,     setProjects]     = useState([])
  const [loading,      setLoading]      = useState(true)
  const [search,       setSearch]       = useState('')
  // Orden y vista son cómo mira cada uno, no datos del workspace: se recuerdan.
  const [sort,         setSortState]    = useState(() => readLS(LS_SORT, SORT_KEYS, 'name'))
  const [view,         setViewState]    = useState(() => readLS(LS_VIEW, ['grid', 'list'], 'grid'))
  const [filterService, setFilterService] = useState('')
  const [filterPerson,  setFilterPerson]  = useState('')
  const [creating,      setCreating]      = useState(false)
  // Esta pantalla es el directorio del workspace (el menú dice "Proyectos", no "Mis
  // proyectos"), así que abre en "Todos"; quien trabaja siempre sobre los suyos lo
  // deja en "Míos" y se le recuerda — es cómo mirar, no un dato del workspace.
  const [scope, setScope] = useState(() => readLS(LS_SCOPE, ['all', 'mine'], 'all'))
  const [showArchived, setShowArchived] = useState(false)
  const [archived,     setArchived]     = useState(null)   // null = todavía no se pidió
  const canCreate = !!user?.isAdmin

  function changeScope(next) { setScope(next); writeLS(LS_SCOPE, next) }
  function setSort(next)     { setSortState(next); writeLS(LS_SORT, next) }
  function setView(next)     { setViewState(next); writeLS(LS_VIEW, next) }

  // Al crear, se abre la ficha del proyecto nuevo (ahí se completan sitio web, redes, portal…).
  function handleCreated(project) {
    setCreating(false)
    navigate(projectHref(project))
  }

  useEffect(() => {
    api.get('/projects')
      .then(r => setProjects(r.data))
      .finally(() => setLoading(false))
  }, [])

  // Los archivados se piden recién al abrirlos, y solo para admin: `GET /projects/all`
  // es `workspaceAdminOnly` y es el único que devuelve los inactivos.
  useEffect(() => {
    if (!showArchived || archived !== null || !user?.isAdmin) return
    api.get('/projects/all')
      .then(r => setArchived((r.data || []).filter(p => !p.active)))
      .catch(() => setArchived([]))
  }, [showArchived, archived, user?.isAdmin])

  // Destacar / quitar destacado (preferencia personal). Optimista + revierte si falla.
  function toggleStar(project) {
    const next = !project.starred
    setProjects(prev => prev.map(p => p.id === project.id ? { ...p, starred: next } : p))
    notifyProjectStarChanged(project, next)
    api.patch(`/projects/${project.id}/star`).catch(() => {
      setProjects(prev => prev.map(p => p.id === project.id ? { ...p, starred: !next } : p))
      notifyProjectStarChanged(project, !next)
    })
  }

  // Derivar listas únicas de servicios y personas del workspace
  const allServices = [...new Map(
    projects.flatMap(p => (p.services ?? []).map(ps => [ps.service.id, ps.service]))
  ).values()].sort((a, b) => a.name.localeCompare(b.name))

  const allMembers = [...new Map(
    projects.flatMap(p => (p.members ?? []).map(pm => [pm.user.id, pm.user]))
  ).values()].sort((a, b) => a.name.localeCompare(b.name))

  const myId = user?.id
  const isMine = p => (p.members ?? []).some(pm => pm.user.id === myId)
  const mineTotal = projects.filter(isMine).length
  const hasFilters = !!(search || filterService || filterPerson)

  function clearFilters() {
    setSearch(''); setFilterService(''); setFilterPerson('')
  }

  const filtered = sortProjects(
    projects.filter(p => {
      if (scope === 'mine' && !isMine(p)) return false
      if (!matchesSearch(p.name, search)) return false
      if (filterService && !(p.services ?? []).some(ps => String(ps.service.id) === filterService)) return false
      if (filterPerson  && !(p.members  ?? []).some(pm => String(pm.user.id)    === filterPerson))  return false
      return true
    }),
    sort
  )

  // Dos grupos: Mis proyectos (donde soy del equipo) y Otros del workspace.
  // ProjectMember es solo la etiqueta de equipo; ver y aportar tareas está abierto a
  // todos. **Ya no hay sección "Destacados"**: viven en la barra lateral, siempre a la
  // vista, y acá sacaban al proyecto de su grupo real (uno mío y destacado desaparecía
  // de "Mis proyectos"). La estrella sigue en cada tarjeta y hay un orden
  // "Destacados primero" para quien los quiera arriba.
  const mineProjects  = filtered.filter(isMine)
  const otherProjects = scope === 'mine' ? [] : filtered.filter(p => !isMine(p))

  const renderGroup = (title, list) => (
    <section className="mb-8">
      <h2 className="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">
        {title}
        <span className="ml-1.5 normal-case font-medium text-gray-400 dark:text-gray-500">· {list.length}</span>
      </h2>
      {view === 'list' ? (
        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 pt-3 overflow-hidden">
          <ListHeader />
          <ul className="divide-y divide-gray-100 dark:divide-gray-700 border-t border-gray-100 dark:border-gray-700">
            {list.map(p => <ProjectRow key={p.id} p={p} onToggleStar={toggleStar} />)}
          </ul>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {list.map(p => <ProjectCard key={p.id} p={p} onToggleStar={toggleStar} />)}
        </div>
      )}
    </section>
  )

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navbar />
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Proyectos</h1>
            <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">
              {projects.length} proyecto{projects.length !== 1 ? 's' : ''} en el workspace
              {mineTotal > 0 && <> · {mineTotal} con vos en el equipo</>}
              {canCreate && (
                <>
                  {' · '}
                  <Link to="/admin?tab=projects" className="text-primary-600 dark:text-primary-400 hover:underline">
                    Administrar proyectos →
                  </Link>
                </>
              )}
            </p>
          </div>
          {canCreate && (
            <button type="button" onClick={() => setCreating(true)}
              className="shrink-0 inline-flex items-center gap-1.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl px-4 py-2 text-sm font-semibold transition-colors">
              <Icon as={Plus} size={16} />
              Nuevo proyecto
            </button>
          )}
        </div>

        {loading && <LoadingSpinner className="py-16" />}

        {!loading && projects.length === 0 && (
          <div className="text-center py-16 text-gray-400">
            <Icon as={FolderOpen} size={32} strokeWidth={1.5} className="mx-auto mb-3" />
            <p className="font-medium">No hay proyectos en este workspace todavía</p>
            {canCreate
              ? <button type="button" onClick={() => setCreating(true)} className="mt-4 bg-primary-600 hover:bg-primary-700 text-white rounded-xl px-4 py-2 text-sm font-semibold">Crear el primero</button>
              : <p className="text-sm mt-1">Pedile a un administrador que cree el primero</p>}
          </div>
        )}

        {!loading && projects.length > 0 && (
          // Buscador + filtros + orden + vista en UNA fila: en mobile el buscador ocupa
          // todo el ancho y el resto baja a una fila propia.
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-6">
            <div className="relative flex-1 min-w-0">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
                <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z" clipRule="evenodd" />
              </svg>
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Buscar proyecto..."
                className="w-full pl-9 pr-9 border border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 rounded-xl py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
              {search && (
                <button onClick={() => setSearch('')} aria-label="Limpiar búsqueda" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4">
                    <path d="M5.28 4.22a.75.75 0 0 0-1.06 1.06L6.94 8l-2.72 2.72a.75.75 0 1 0 1.06 1.06L8 9.06l2.72 2.72a.75.75 0 0 0-1.06-1.06L8 6.94 5.28 4.22Z" />
                  </svg>
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {/* El alcance va primero porque cambia QUÉ se lista; los demás filtran
                  dentro de eso. "Todos" es el default: el menú promete el directorio. */}
              <div className="inline-flex rounded-xl border border-gray-300 dark:border-gray-600 overflow-hidden">
                {[{ k: 'all', label: 'Todos' }, { k: 'mine', label: 'Míos' }].map(o => (
                  <button
                    key={o.k}
                    type="button"
                    onClick={() => changeScope(o.k)}
                    aria-pressed={scope === o.k}
                    className={`px-3 py-2 text-sm transition-colors ${scope === o.k
                      ? 'bg-primary-50 text-primary-700 font-semibold dark:bg-primary-900/20 dark:text-primary-400'
                      : 'text-gray-600 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-700'}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              {allServices.length > 0 && (
                <ToolbarSelect value={filterService} onChange={setFilterService} active={!!filterService} label="Servicio">
                  <option value="">Servicio</option>
                  {allServices.map(s => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
                </ToolbarSelect>
              )}
              {allMembers.length > 0 && (
                <ToolbarSelect value={filterPerson} onChange={setFilterPerson} active={!!filterPerson} label="Persona">
                  <option value="">Persona</option>
                  {allMembers.map(m => <option key={m.id} value={String(m.id)}>{m.name}</option>)}
                </ToolbarSelect>
              )}
              <ToolbarSelect value={sort} onChange={setSort} label="Ordenar">
                {SORT_CHOICES.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </ToolbarSelect>
              {/* Tarjetas / lista: botones solo-ícono (ver convención de íconos). */}
              <div className="inline-flex rounded-xl border border-gray-300 dark:border-gray-600 overflow-hidden">
                {[{ k: 'grid', icon: LayoutGrid, label: 'Ver como tarjetas' }, { k: 'list', icon: List, label: 'Ver como lista' }].map(o => (
                  <button
                    key={o.k}
                    type="button"
                    onClick={() => setView(o.k)}
                    aria-pressed={view === o.k}
                    aria-label={o.label}
                    title={o.label}
                    className={`px-2.5 py-2 transition-colors ${view === o.k
                      ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/20 dark:text-primary-400'
                      : 'text-gray-500 hover:bg-gray-50 dark:text-gray-400 dark:hover:bg-gray-700'}`}
                  >
                    <Icon as={o.icon} size={16} />
                  </button>
                ))}
              </div>
              {hasFilters && (
                <button type="button" onClick={clearFilters}
                  className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 px-1">
                  Limpiar
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && filtered.length === 0 && hasFilters && (
          <div className="text-center py-10">
            <p className="text-sm text-gray-400">Ningún proyecto coincide con los filtros.</p>
            <button type="button" onClick={clearFilters} className="mt-2 text-sm text-primary-600 dark:text-primary-400 hover:underline">
              Limpiar filtros
            </button>
          </div>
        )}

        {!loading && projects.length > 0 && scope === 'mine' && mineTotal === 0 && !hasFilters && (
          <div className="text-center py-10">
            <p className="text-sm text-gray-500 dark:text-gray-400">No sos parte del equipo de ningún proyecto.</p>
            <p className="text-xs text-gray-400 mt-1">Igual podés ver cualquier proyecto y crearle tareas.</p>
            <button type="button" onClick={() => changeScope('all')} className="mt-3 text-sm text-primary-600 dark:text-primary-400 hover:underline">
              Ver todos los proyectos
            </button>
          </div>
        )}

        {mineProjects.length > 0 && renderGroup('Mis proyectos', mineProjects)}
        {otherProjects.length > 0 && renderGroup('Otros proyectos del workspace', otherProjects)}

        {/* Archivados: hasta ahora solo se veían desde Admin → Proyectos. Van al final,
            plegados, porque la pregunta "¿dónde quedó aquel proyecto?" es real pero rara. */}
        {!loading && canCreate && (
          <section className="mt-10 border-t border-gray-200 dark:border-gray-700 pt-5">
            <button
              type="button"
              onClick={() => setShowArchived(v => !v)}
              className="flex items-center gap-1.5 text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-expanded={showArchived}
            >
              Archivados
              {archived !== null && (
                <span className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500 rounded-full px-2 py-0.5 normal-case">
                  {archived.length}
                </span>
              )}
              <Icon as={ChevronDown} size={14} className={`transition-transform ${showArchived ? '' : '-rotate-90'}`} />
            </button>
            {showArchived && (
              archived === null
                ? <LoadingSpinner className="py-6" />
                : archived.length === 0
                  ? <p className="text-sm text-gray-400 mt-3">No hay proyectos archivados.</p>
                  : (
                    <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-700">
                      {archived.map(p => (
                        <li key={p.id}>
                          <Link
                            to={projectHref(p)}
                            className="flex items-center justify-between gap-3 py-2.5 text-sm text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
                          >
                            <span className="truncate">{p.name}</span>
                            <span className="text-xs text-gray-400 flex-shrink-0">Archivado</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )
            )}
          </section>
        )}
      <NewProjectModal open={creating} onClose={() => setCreating(false)} onCreated={handleCreated} currentUserId={user?.id} />
      </main>
    </div>
  )
}
