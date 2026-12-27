import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Check, ChevronDown, X } from 'lucide-react'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { refreshNotifications } from '../../hooks/useNotifications'
import { avatarUrl } from '../../utils/avatarUrl'
import { actionSections, infoSections, notificationDest, notificationIcon, opensTask, shortTime } from '../../lib/notificationDisplay'
import { Icon } from '../ui/Icon'

// Con un modal encima, Escape es del modal. Se mira que esté en pantalla porque la pizarra
// queda montada fuera de ella.
function modalOnScreen() {
  return [...document.querySelectorAll('.fixed.inset-0')].some(el => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
  })
}

const openEvent = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }))

function Row({ n, dest, highlight, showProject = true, onOpen, onRead }) {
  const red = n.urgent && !n.read
  const badge = red ? 'bg-red-600 text-white' : 'bg-gray-500 text-white dark:bg-gray-600'
  return (
    <li className="group flex items-start border-b border-gray-100 dark:border-gray-700/60">
      <Link
        to={dest || '#'}
        onClick={e => onOpen(e, n, dest)}
        className="flex-1 min-w-0 flex items-start gap-3 pl-5 pr-2 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40 focus-visible:bg-gray-50 dark:focus-visible:bg-gray-700/40 outline-none transition-colors"
      >
        <span className="relative flex-shrink-0 mt-0.5">
          {n.actor ? (
            <>
              <img src={avatarUrl(n.actor.avatar)} alt="" className="w-8 h-8 rounded-full object-cover border border-gray-200 dark:border-gray-600" />
              <span className={`absolute -bottom-0.5 -right-1 w-4 h-4 rounded-full flex items-center justify-center ring-2 ring-white dark:ring-gray-800 ${badge}`}>
                <Icon as={notificationIcon(n)} size={9} strokeWidth={2.75} />
              </span>
            </>
          ) : (
            <span className={`w-8 h-8 rounded-full flex items-center justify-center ${red ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}>
              <Icon as={notificationIcon(n)} size={16} />
            </span>
          )}
        </span>
        <span className="flex-1 min-w-0">
          <span className={`block text-sm leading-snug break-words ${highlight ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`}>
            {/* Sin actor, el mensaje ya dice quién fue ("María (cliente) aprobó…"). */}
            {n.actor && <span className="font-semibold">{n.actor.name} </span>}
            {n.message}
          </span>
          <span className="block mt-0.5 text-xs text-gray-500 dark:text-gray-400 truncate">
            {showProject && n.project?.name ? `${n.project.name} · ` : ''}{shortTime(n.createdAt)}
          </span>
        </span>
      </Link>
      {onRead && (
        <button
          type="button"
          onClick={() => onRead([n.id])}
          title="Marcar como leída"
          aria-label="Marcar como leída"
          className="flex-shrink-0 w-11 h-11 lg:w-8 lg:h-8 mt-1.5 mr-2 lg:mr-3 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-700 dark:hover:text-gray-200 transition-colors"
        >
          <Icon as={Check} size={16} />
        </button>
      )}
    </li>
  )
}

function Section({ title, urgent, children }) {
  return (
    <section>
      <h3 className={`px-5 pt-4 pb-1 text-xs font-semibold ${urgent ? 'text-red-700 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>{title}</h3>
      <ul>{children}</ul>
    </section>
  )
}

/**
 * Panel de notificaciones: se abre al costado de la barra (pantalla completa en mobile).
 *
 * En "Para vos" abrir el panel NO marca nada como leído: se lee al abrir cada una o al
 * tildarla. Así el número dice cuánto falta y no cuánto se miró. "Para enterarte" es lo
 * contrario: verla alcanza.
 */
export default function NotificationsPanel({ items, loading, count, hasInfo, markRead, onClose, triggerRef, className = '' }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [tab, setTab] = useState('action')
  const [project, setProject] = useState('')
  const [seenOpen, setSeenOpen] = useState(false)
  // Las que estaban sin leer al entrar a "Para enterarte" siguen resaltadas mientras se mira.
  const [fresh, setFresh] = useState(() => new Set())
  const panelRef = useRef(null)

  useEffect(() => { refreshNotifications() }, [])

  useEffect(() => {
    // Un modal abierto desde el panel (la tarea) no es "afuera": cerrarlo no cierra el panel.
    const inModal = el => el.closest?.('.fixed.inset-0, [data-modal-backdrop]')
    function onDown(e) {
      if (panelRef.current?.contains(e.target) || triggerRef?.current?.contains(e.target) || inModal(e.target)) return
      onClose()
    }
    function onKey(e) {
      if (e.key === 'Escape' && !modalOnScreen()) onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose, triggerRef])

  const projects = useMemo(() => {
    const byId = new Map(items.filter(n => n.project).map(n => [n.project.id, n.project.name]))
    return [...byId].sort((a, b) => a[1].localeCompare(b[1], 'es'))
  }, [items])

  const visible = useMemo(
    () => items.filter(n => n.bucket === tab && (!project || String(n.project?.id) === project)),
    [items, tab, project],
  )
  const { sections, seen } = useMemo(
    () => (tab === 'action' ? actionSections(visible) : { sections: infoSections(visible), seen: [] }),
    [tab, visible],
  )

  useEffect(() => {
    if (tab !== 'info') return
    const ids = visible.filter(n => !n.read).map(n => n.id)
    if (ids.length === 0) return
    setFresh(prev => new Set([...prev, ...ids]))
    markRead(ids)
  }, [tab, visible, markRead])

  async function openTask(n, dest) {
    try {
      const { data } = await api.get('/search', { params: { q: `#${n.taskId}` } })
      const task = data?.tasks?.find(t => t.id === n.taskId)
      if (task) return openEvent('bliss:open-task', task)
    } catch { /* cae al proyecto */ }
    onClose()
    if (dest) navigate(dest)
  }

  function handleOpen(e, n, dest) {
    if (!n.read) markRead([n.id])
    // Ctrl/Cmd+clic: que el navegador abra la pestaña nueva.
    if (dest && (e.metaKey || e.ctrlKey || e.shiftKey)) return
    if (opensTask(n)) {
      e.preventDefault()
      openTask(n, dest)
      return
    }
    if (!dest) e.preventDefault()
    if (n.type === 'GAME_LAUNCHED' && n.gameId) openEvent('bliss:open-game', { gameId: n.gameId })
    if (n.type === 'CHAT_MENTION') openEvent('bliss:open-chat', { slug: n.channel?.slug || null, messageId: n.chatMessageId || null })
    onClose()
  }

  const unreadVisible = visible.filter(n => !n.read)
  const tabClass = active => `flex-shrink-0 whitespace-nowrap flex items-center gap-1.5 pt-1 pb-2.5 text-sm font-semibold border-b-2 transition-colors ${
    active
      ? 'border-primary-600 text-gray-900 dark:text-white'
      : 'border-transparent text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200'
  }`
  const row = (n, extra) => (
    <Row key={n.id} n={n} dest={notificationDest(n, { isAdmin: user?.isAdmin === true })} onOpen={handleOpen} {...extra} />
  )

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Notificaciones"
      className={`fixed inset-y-0 z-50 flex flex-col bg-white dark:bg-gray-800 lg:border-r border-gray-200 dark:border-gray-700 lg:shadow-2xl ${className}`}
    >
      <header className="px-5 pt-4 border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-lg font-bold text-gray-900 dark:text-white">Notificaciones</h2>
          {tab === 'action' && unreadVisible.length > 0 && (
            <button type="button" onClick={() => markRead(unreadVisible.map(n => n.id))}
              className="px-2 py-1.5 rounded-lg text-xs font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200 transition-colors">
              Marcar todas
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Cerrar notificaciones"
            className="w-11 h-11 lg:w-8 lg:h-8 -mr-2 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700 transition-colors">
            <Icon as={X} size={18} />
          </button>
        </div>
        <div className="mt-2 flex items-end gap-4 lg:gap-5">
          <button type="button" onClick={() => { setTab('action'); setFresh(new Set()) }} aria-pressed={tab === 'action'} className={tabClass(tab === 'action')}>
            Para vos{count > 0 && ` · ${count}`}
          </button>
          <button type="button" onClick={() => setTab('info')} aria-pressed={tab === 'info'} className={tabClass(tab === 'info')}>
            Para enterarte
            {hasInfo && <span className="w-1.5 h-1.5 rounded-full bg-gray-400" title="Hay novedades" />}
          </button>
          {projects.length > 1 && (
            <select value={project} onChange={e => setProject(e.target.value)} aria-label="Filtrar por proyecto"
              className="ml-auto mb-2 min-w-0 max-w-[9.5rem] h-8 px-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-xs text-gray-700 dark:text-gray-200">
              <option value="">Todos los proyectos</option>
              {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto overscroll-contain pb-6">
        {sections.map(s => (
          <Section key={s.title} title={s.title} urgent={s.urgent}>
            {s.items.map(n => row(n, tab === 'action'
              ? { highlight: true, onRead: markRead }
              : { highlight: !n.read || fresh.has(n.id), showProject: false }))}
          </Section>
        ))}

        {sections.length === 0 && (
          <div className="px-8 py-14 text-center">
            <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">
              {loading ? 'Cargando…' : tab === 'action' ? 'No hay nada esperándote' : 'Sin novedades'}
            </p>
            {!loading && project && <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">En este proyecto. Probá con todos.</p>}
          </div>
        )}

        {seen.length > 0 && (
          <section className="mt-2">
            <button type="button" onClick={() => setSeenOpen(o => !o)} aria-expanded={seenOpen}
              className="w-full flex items-center gap-1.5 px-5 py-3 text-xs font-semibold text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200">
              Ya leídas
              <Icon as={ChevronDown} size={14} className={`transition-transform ${seenOpen ? '' : '-rotate-90'}`} />
            </button>
            {seenOpen && <ul>{seen.map(n => row(n))}</ul>}
          </section>
        )}
      </div>
    </div>
  )
}
