import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, X } from 'lucide-react'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { refreshNotifications } from '../../hooks/useNotifications'
import { actionSections, infoSections, notificationDest, opensTask, readOnOpen } from '../../lib/notificationDisplay'
import { Icon } from '../ui/Icon'
import NotificationRow from './NotificationRow'

const NOTICE_MS = 7000

// Con un modal encima, Escape es del modal. Se mira que esté en pantalla porque la pizarra
// queda montada fuera de ella.
function modalOnScreen() {
  return [...document.querySelectorAll('.fixed.inset-0')].some(el => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
  })
}

const openEvent = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }))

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
 * En "Para vos" abrir el panel NO marca nada como leído: se va al abrir cada una, con
 * "Listo" o al resolverla. Y lo que espera una decisión (`selfCloses`) ni siquiera al
 * abrirla. Así el número dice cuánto falta y no cuánto se miró. "Para enterarte" es lo
 * contrario: verla alcanza.
 */
export default function NotificationsPanel({ items, loading, count, hasInfo, markRead, markUnread, onClose, triggerRef, className = '' }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [tab, setTab] = useState('action')
  const [project, setProject] = useState('')
  const [seenOpen, setSeenOpen] = useState(false)
  // Las que estaban sin leer al entrar a "Para enterarte" siguen resaltadas mientras se mira.
  const [fresh, setFresh] = useState(() => new Set())
  const [notice, setNotice] = useState(null) // { text, undo?: ids }
  const panelRef = useRef(null)

  useEffect(() => { refreshNotifications() }, [])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [notice])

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

  function done(ids, text = 'Marcada como lista') {
    markRead(ids)
    setNotice({ text, undo: ids })
  }

  async function undo() {
    const ids = notice.undo
    setNotice(null)
    try { await markUnread(ids) } catch { setNotice({ text: 'No se pudo deshacer. Está en "Ya leídas".' }) }
  }

  // Resuelta desde la fila. La lista se vuelve a pedir porque puede haber cambiado algo más.
  function handleResolved(ids, text, action) {
    markRead(ids)
    setNotice({ text })
    refreshNotifications()
    // Destrabar o aceptar una reunión mueve tareas: que se vea en la pantalla de atrás.
    if (action === 'unblock' || action === 'invite') openEvent('bliss:task-created')
  }

  function handleOpen(e, group, dest) {
    const n = group.lead
    markRead(readOnOpen(group))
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
  const row = (g, extra) => (
    <NotificationRow key={g.id} group={g} dest={notificationDest(g.lead, { isAdmin: user?.isAdmin === true })} onOpen={handleOpen} {...extra} />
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
            <button type="button" onClick={() => done(unreadVisible.map(n => n.id), 'Todas marcadas como listas')}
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
            {s.rows.map(g => row(g, tab === 'action'
              ? { highlight: true, onRead: ids => done(ids), onResolved: handleResolved }
              : { highlight: g.items.some(n => !n.read || fresh.has(n.id)), showProject: false }))}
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
            {seenOpen && <ul>{seen.map(g => row(g))}</ul>}
          </section>
        )}
      </div>

      {notice && (
        <div role="status" className="flex items-center gap-3 mx-4 mb-4 px-4 py-1.5 min-h-11 rounded-xl bg-gray-900 dark:bg-gray-700 text-sm text-white shadow-lg">
          <span className="flex-1 min-w-0">{notice.text}</span>
          {notice.undo && (
            <button type="button" onClick={undo} className="min-h-11 lg:min-h-8 px-2 font-semibold underline underline-offset-2">Deshacer</button>
          )}
        </div>
      )}
    </div>
  )
}
