import { useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../api/client'
import { avatarUrl } from '../../utils/avatarUrl'
import { notifyNavCountsChanged } from '../../hooks/useNavCounts'
import { closingHint, groupAction, messageParts, notificationIcon, openLabel, shortTime } from '../../lib/notificationDisplay'
import { Icon } from '../ui/Icon'

const MAX_LINES = 3

// Lo que se está escribiendo, por fila. Vive fuera del componente porque el panel se cierra
// con un clic afuera y la fila puede cambiar de sección si llega otra novedad.
const drafts = new Map()

const BTN = 'inline-flex items-center justify-center min-h-11 lg:min-h-8 px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50'
const PRIMARY = `${BTN} bg-primary-600 hover:bg-primary-700 text-white`
const SECONDARY = `${BTN} border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700`
const PLAIN = `${BTN} text-gray-500 hover:text-gray-800 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-700`

const DECISION = {
  leave:   { url: n => `/vacation/admin/requests/${n.vacationRequestId}` },
  benefit: { url: n => `/benefits/admin/requests/${n.benefitRequestId}` },
}

const fmtNum = n => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ','))
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function Text({ n, strong }) {
  const { name, text } = messageParts(n)
  return (
    <span className={`block text-sm leading-snug break-words ${strong ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`}>
      {/* Sin actor, el mensaje ya dice quién fue ("María (cliente) aprobó…"). */}
      {name && <span className="font-semibold">{name} </span>}
      {text}
    </span>
  )
}

const Excerpt = ({ children }) => (
  <span className="block mt-1 pl-2.5 border-l-2 border-gray-200 dark:border-gray-600 text-sm leading-snug text-gray-700 dark:text-gray-300 break-words line-clamp-3">{children}</span>
)

// Una novedad dentro de una fila agrupada: la tarea ya está en el título, así que del
// comentario alcanza con quién y qué dijo.
function Line({ n }) {
  const { name, text } = messageParts(n)
  return (
    <span className="block text-sm leading-snug text-gray-700 dark:text-gray-300 break-words line-clamp-2">
      <span className="font-semibold">{name || (n.excerpt ? 'Tu agente' : '')}{(name || n.excerpt) && (n.excerpt ? ': ' : ' ')}</span>
      {n.excerpt || text}
    </span>
  )
}

function Review({ review }) {
  const { balance, overlaps, note } = review
  const negative = balance && balance.to < 0
  return (
    <span className="block mt-1 space-y-0.5 text-xs text-gray-500 dark:text-gray-400">
      {balance && (
        <span className={`block ${negative ? 'font-medium text-red-600 dark:text-red-400' : ''}`}>
          Saldo: {fmtNum(balance.from)} → {fmtNum(balance.to)} {balance.unit}{negative ? ' (queda negativo)' : ''}
        </span>
      )}
      {overlaps.length > 0 && <span className="block text-amber-700 dark:text-amber-400">Coincide con la licencia de {overlaps.join(', ')}</span>}
      {note && <span className="block italic break-words">“{note}”</span>}
    </span>
  )
}

/** Botones de la fila y el formulario que abren ("Responder", "Rechazar"). */
function Actions({ group, dest, onOpen, onRead, onResolved }) {
  const n = group.lead
  const action = groupAction(group)
  const target = group.items.find(i => i.action === action) || n
  const [text, setText] = useState(drafts.get(group.id) || '')
  const [writing, setWriting] = useState(() => drafts.has(group.id))
  const [saving, setSaving] = useState(null)
  const [error, setError] = useState('')
  const ids = group.items.map(i => i.id)

  const write = value => { drafts.set(group.id, value); setText(value) }
  function cancel() { drafts.delete(group.id); setText(''); setWriting(false); setError('') }

  async function run(key, request, done) {
    setSaving(key)
    setError('')
    try {
      const { data } = await request()
      drafts.delete(group.id)
      onResolved(ids, done(data), action)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar. Probá de nuevo.')
      setSaving(null)
    }
  }

  const decide = status => {
    if (status === 'rejected' && !text.trim()) { setError('Contale el motivo: le llega en la notificación.'); return }
    run(status, async () => {
      try {
        await api.patch(DECISION[action].url(target), { status, reviewNote: status === 'rejected' ? text.trim() : '' })
      } catch (err) {
        if (err.response?.status !== 409) throw err
        return { data: { already: true } } // la decidió otra persona mientras tanto
      } finally { notifyNavCountsChanged() }
      return { data: {} }
    }, data => (data.already ? 'Ya la había resuelto otra persona' : status === 'approved' ? 'Solicitud aprobada' : 'Solicitud rechazada'))
  }

  const respond = status => run(status,
    () => api.post(`/calendar/events/${target.calendarEventId}/respond`, { status }),
    () => (status === 'accepted' ? 'Aceptaste la reunión' : 'Avisamos que no podés'))

  function send() {
    if (!text.trim()) { setError(action === 'unblock' ? 'Escribile qué necesita para seguir.' : 'Escribí tu respuesta.'); return }
    if (action === 'unblock') {
      run('send', () => api.patch(`/tasks/${target.taskId}/unblock`, { reply: text.trim() }), () => 'Respondida: tu agente la puede retomar')
    } else {
      run('send', () => api.post(`/tasks/${target.taskId}/comments`, { text: text.trim() }), () => 'Respuesta enviada')
    }
  }

  const rejecting = !!DECISION[action]
  const submit = rejecting ? () => decide('rejected') : send

  if (writing) {
    return (
      <div className="pl-16 pr-5 pb-3">
        <textarea
          autoFocus
          rows={2}
          value={text}
          onChange={e => write(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') { e.stopPropagation(); cancel() }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !saving) { e.preventDefault(); submit() }
          }}
          aria-label={rejecting ? 'Motivo del rechazo' : 'Tu respuesta'}
          placeholder={rejecting ? 'Motivo del rechazo (le llega a la persona)' : action === 'unblock' ? 'Lo que necesita saber para seguir…' : 'Tu respuesta…'}
          className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-base lg:text-sm text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500 resize-y"
        />
        {error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
        <div className="mt-1.5 flex items-center gap-2">
          <button type="button" onClick={submit} disabled={!!saving}
            className={rejecting ? `${BTN} bg-red-600 hover:bg-red-700 text-white` : PRIMARY}>
            {saving ? 'Enviando…' : rejecting ? 'Rechazar solicitud' : action === 'unblock' ? 'Responder y desbloquear' : 'Enviar'}
          </button>
          <button type="button" onClick={cancel} disabled={!!saving} className={PLAIN}>Cancelar</button>
        </div>
      </div>
    )
  }

  const hint = closingHint(n) || (action === 'invite' && n.calendarEvent?.recurrenceId ? 'Se repite: si aceptás, vale para toda la serie' : null)
  return (
    <div className="pl-16 pr-3 pb-3">
      <div className="flex flex-wrap items-center gap-2">
        {rejecting && (
          <>
            <button type="button" onClick={() => decide('approved')} disabled={!!saving} className={PRIMARY}>{saving ? 'Aprobando…' : 'Aprobar'}</button>
            <button type="button" onClick={() => { setError(''); setWriting(true) }} disabled={!!saving} className={SECONDARY}>Rechazar</button>
          </>
        )}
        {action === 'invite' && (
          <>
            <button type="button" onClick={() => respond('accepted')} disabled={!!saving} className={PRIMARY}>{saving === 'accepted' ? 'Guardando…' : 'Acepto'}</button>
            <button type="button" onClick={() => respond('declined')} disabled={!!saving} className={SECONDARY}>{saving === 'declined' ? 'Guardando…' : 'No puedo'}</button>
          </>
        )}
        {(action === 'reply' || action === 'unblock') && (
          <button type="button" onClick={() => { setError(''); setWriting(true) }} className={action === 'unblock' ? PRIMARY : SECONDARY}>Responder</button>
        )}
        <Link to={dest || '#'} onClick={e => onOpen(e, group, dest)} className={action ? PLAIN : SECONDARY}>{openLabel(n)}</Link>
        {/* Lo que espera un sí o un no se va al decidirlo, no tildándolo. */}
        {!rejecting && action !== 'invite' && (
          <button type="button" onClick={() => onRead(ids)} title="Sacarla de pendientes" className={`${PLAIN} ml-auto`}>Listo</button>
        )}
      </div>
      {error && <p role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {hint && <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{hint}</p>}
    </div>
  )
}

/**
 * Una fila del panel: una notificación, o todas las novedades de una misma tarea
 * (`groupByTask`). Los botones van solo en lo pendiente (`onRead`).
 */
export default function NotificationRow({ group, dest, highlight, showProject = true, onOpen, onRead, onResolved }) {
  const n = group.lead
  const many = group.items.length > 1
  const red = group.urgent && !n.read
  const badge = red ? 'bg-red-600 text-white' : 'bg-gray-500 text-white dark:bg-gray-600'
  const hidden = group.items.length - MAX_LINES
  return (
    <li className="border-b border-gray-100 dark:border-gray-700/60">
      <Link
        to={dest || '#'}
        onClick={e => onOpen(e, group, dest)}
        className="flex items-start gap-3 px-5 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40 focus-visible:bg-gray-50 dark:focus-visible:bg-gray-700/40 outline-none transition-colors"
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
          {many && n.taskTitle ? (
            <>
              <span className={`block text-sm font-semibold leading-snug break-words line-clamp-2 ${highlight ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`}>{n.taskTitle}</span>
              <span className="block mt-1 space-y-1">
                {group.items.slice(0, MAX_LINES).map(i => <Line key={i.id} n={i} />)}
              </span>
            </>
          ) : (
            <>
              <Text n={n} strong={highlight} />
              {n.excerpt && <Excerpt>{n.excerpt}</Excerpt>}
              {n.review && <Review review={n.review} />}
            </>
          )}
          <span className="block mt-1 text-xs text-gray-500 dark:text-gray-400 truncate">
            {many && `${plural(group.items.length, 'novedad', 'novedades')}${hidden > 0 ? ` (${hidden} más en la tarea)` : ''} · `}
            {showProject && n.project?.name ? `${n.project.name} · ` : ''}{shortTime(n.createdAt)}
          </span>
        </span>
      </Link>
      {onRead && <Actions group={group} dest={dest} onOpen={onOpen} onRead={onRead} onResolved={onResolved} />}
    </li>
  )
}
