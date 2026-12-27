import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import LoadingSpinner from '../LoadingSpinner'
import { whatsappMediaUrl } from '../../utils/whatsappMediaUrl'
import { agentName } from '../../hooks/useMyAgents'
import { groupReactions, canReactTo, reactionAuthor } from '../../lib/whatsappReactions'
import WhatsappReactionPicker from './WhatsappReactionPicker'
import { FileText, SmilePlus, TriangleAlert } from 'lucide-react'
import { Icon } from '../ui/Icon'

// Mantener apretado un mensaje (pantallas táctiles) abre el selector de reacción.
const LONG_PRESS_MS = 450
// Alto aproximado del selector con la grilla completa abierta: si no entra
// arriba del mensaje dentro del área que scrollea, se abre hacia abajo.
const PICKER_HEIGHT = 320

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' })
}

function dayLabel(iso) {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1)
  const sameDay = (a, b) => a.toDateString() === b.toDateString()
  if (sameDay(d, today)) return 'Hoy'
  if (sameDay(d, yesterday)) return 'Ayer'
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined, timeZone: 'America/Argentina/Buenos_Aires' })
}

function fmtBytes(n) {
  if (!n) return ''
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// Adjunto de un mensaje (Fase 3 del plan) — la url es siempre pública/no
// adivinable, ver whatsappMediaUrl. Documento se muestra como tarjeta con
// ícono + nombre + tamaño y abre en pestaña nueva; el resto se renderiza inline.
function MediaContent({ media }) {
  const url = whatsappMediaUrl(media.id)
  if (media.kind === 'image' || media.kind === 'sticker') {
    return (
      <a href={url} target="_blank" rel="noreferrer">
        <img src={url} alt="" className="rounded-lg max-w-full max-h-64 object-contain mb-1" />
      </a>
    )
  }
  if (media.kind === 'video') {
    return <video controls src={url} className="rounded-lg max-w-full max-h-64 mb-1" />
  }
  if (media.kind === 'audio') {
    return <audio controls src={url} className="max-w-full mb-1" style={{ minWidth: 220 }} />
  }
  // document
  return (
    <a
      href={url} target="_blank" rel="noreferrer"
      className="flex items-center gap-2 bg-black/5 dark:bg-white/10 rounded-lg px-2.5 py-2 mb-1 hover:bg-black/10 dark:hover:bg-white/20 transition-colors"
    >
      <span><Icon as={FileText} size={20} className="inline-block text-gray-300 dark:text-gray-600" /></span>
      <span className="min-w-0">
        <span className="block text-xs font-medium truncate max-w-[180px]">{media.fileName || 'Documento'}</span>
        {media.sizeBytes ? <span className="block text-[10px] opacity-70">{fmtBytes(media.sizeBytes)}</span> : null}
      </span>
    </a>
  )
}

// ✓ enviado · ✓✓ entregado · ✓✓ (azul) leído · ⚠️ falló — mismo lenguaje visual
// que WhatsApp, para que el equipo lo lea de un vistazo.
function StatusTicks({ status }) {
  if (status === 'failed') return <span title="Falló el envío" className="text-red-400"><Icon as={TriangleAlert} size={12} className="inline" /></span>
  if (status === 'read')   return <span className="text-sky-400" title="Leído">✓✓</span>
  if (status === 'delivered') return <span title="Entregado">✓✓</span>
  return <span title="Enviado">✓</span>
}

// Reacciones pegadas abajo del mensaje, como en WhatsApp: la del contacto y la
// nuestra. La nuestra se saca tocándola (si se puede reaccionar).
function ReactionBadge({ slot, out, onRemoveOwn }) {
  const list = [slot.in, slot.out].filter(Boolean)
  if (list.length === 0) return null
  return (
    <div className={`absolute -bottom-3.5 ${out ? 'right-2' : 'left-2'} flex items-center gap-0.5 rounded-full px-1 py-px text-sm leading-none
      bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 shadow-sm`}>
      {list.map(r => {
        const own = r.direction === 'out'
        const title = `${reactionAuthor(r)}${own && onRemoveOwn ? ' · tocá para sacarla' : ''}`
        return own && onRemoveOwn ? (
          <button key={r.id} type="button" onClick={onRemoveOwn} title={title} aria-label={`Sacar la reacción ${r.reactionEmoji}`} className="px-0.5 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700">
            {r.reactionEmoji}
          </button>
        ) : (
          <span key={r.id} title={title} className="px-0.5">{r.reactionEmoji}</span>
        )
      })}
    </div>
  )
}

// Vista de hilo estilo WhatsApp: burbujas a la derecha (nosotros) / izquierda
// (el lead) — a diferencia del chat interno (MessageList.jsx), acá la
// dirección del mensaje es lo que importa, no quién de nuestro equipo lo
// mandó, así que no hay avatares por mensaje.
//
// Reacciones: con `onReact(message, emoji)` (emoji '' = sacar la nuestra) y
// `canReact` (ventana de 24 hs abierta) aparece el botón de reaccionar al
// pasar el mouse, o se mantiene apretado el mensaje en pantallas táctiles.
export default function WhatsappMessageList({ messages, loading, loadingMore, hasMore, onLoadMore, onReact, canReact = false }) {
  const scrollRef = useRef(null)
  const [picker, setPicker] = useState(null) // { id, placement }
  const [reactError, setReactError] = useState(null) // { id, text }
  const longPressRef = useRef(null)
  const { byTarget, attached } = useMemo(() => groupReactions(messages), [messages])
  const visible = useMemo(() => messages.filter(m => !attached.has(m.id)), [messages, attached])
  const reactEnabled = Boolean(onReact && canReact)

  const openPicker = useCallback((id, anchor) => {
    const container = scrollRef.current?.getBoundingClientRect()
    const rect = anchor?.getBoundingClientRect()
    const placement = container && rect && rect.top - container.top < PICKER_HEIGHT ? 'below' : 'above'
    setPicker({ id, placement })
  }, [])
  const closePicker = useCallback(() => setPicker(null), [])

  const react = useCallback(async (message, emoji) => {
    setReactError(null)
    try {
      await onReact(message, emoji)
    } catch (err) {
      setReactError({ id: message.id, text: err.response?.data?.error || 'No se pudo enviar la reacción' })
    }
  }, [onReact])

  useEffect(() => {
    if (!reactError) return
    const t = setTimeout(() => setReactError(null), 5000)
    return () => clearTimeout(t)
  }, [reactError])

  function startLongPress(message, e) {
    if (!reactEnabled || !canReactTo(message)) return
    const anchor = e.currentTarget
    clearTimeout(longPressRef.current)
    longPressRef.current = setTimeout(() => {
      navigator.vibrate?.(15)
      openPicker(message.id, anchor)
    }, LONG_PRESS_MS)
  }
  function cancelLongPress() { clearTimeout(longPressRef.current) }
  useEffect(() => () => clearTimeout(longPressRef.current), [])

  const bottomRef = useRef(null)
  const prependAdjustRef = useRef(null)
  const [didInitialScroll, setDidInitialScroll] = useState(false)
  const prevLenRef = useRef(0)

  useEffect(() => {
    if (loading) { setDidInitialScroll(false); return }
    if (didInitialScroll) return
    bottomRef.current?.scrollIntoView()
    setDidInitialScroll(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  useEffect(() => {
    if (!didInitialScroll || prependAdjustRef.current) return
    const el = scrollRef.current
    if (!el) return
    const wasNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 150
    if (messages.length > prevLenRef.current && wasNearBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
    prevLenRef.current = messages.length
  }, [messages.length, didInitialScroll])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !prependAdjustRef.current) return
    const { scrollHeight, scrollTop } = prependAdjustRef.current
    el.scrollTop = scrollTop + (el.scrollHeight - scrollHeight)
    prependAdjustRef.current = null
  }, [messages])

  function handleScroll() {
    const el = scrollRef.current
    if (!el || loadingMore || !hasMore) return
    if (el.scrollTop < 80) {
      prependAdjustRef.current = { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop }
      onLoadMore()
    }
  }

  if (loading) return <LoadingSpinner size="sm" className="flex-1 py-10" />

  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-sm text-gray-400 dark:text-gray-500">Sin mensajes en esta conversación todavía.</p>
      </div>
    )
  }

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-4 py-3 bg-gray-50 dark:bg-gray-900/40">
      {loadingMore && <LoadingSpinner size="sm" className="py-2" />}
      {visible.map((m, i) => {
        const prev = visible[i - 1]
        const isNewDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt)
        const out = m.direction === 'out'
        const slot = byTarget.get(m.id)
        const hasReactions = Boolean(slot?.in || slot?.out)
        const reactable = reactEnabled && canReactTo(m)
        const ownEmoji = slot?.out?.reactionEmoji || ''
        return (
          <div key={m.id}>
            {isNewDay && (
              <div className="flex items-center gap-3 my-3">
                <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
                <span className="text-xs font-medium text-gray-400 dark:text-gray-500">{dayLabel(m.createdAt)}</span>
                <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
              </div>
            )}
            <div className={`group flex items-center gap-1 ${hasReactions ? 'mb-5' : 'mb-1.5'} ${out ? 'justify-end' : 'justify-start'}`}>
              {reactable && (
                // Del lado de afuera del mensaje, como en WhatsApp Web. Sin
                // mouse (hover: none) no se muestra: ahí se mantiene apretado.
                <div className={`relative ${out ? 'order-first' : 'order-last'} [@media(hover:none)]:hidden`}>
                  <button
                    type="button"
                    onClick={e => (picker?.id === m.id ? closePicker() : openPicker(m.id, e.currentTarget))}
                    title="Reaccionar"
                    aria-label="Reaccionar"
                    className={`p-1 rounded-full text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-200/70 dark:hover:bg-gray-700 transition-opacity ${
                      picker?.id === m.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                    }`}
                  >
                    <Icon as={SmilePlus} size={16} />
                  </button>
                </div>
              )}
              <div
                onTouchStart={e => startLongPress(m, e)}
                onTouchEnd={cancelLongPress}
                onTouchMove={cancelLongPress}
                onTouchCancel={cancelLongPress}
                onContextMenu={e => { if (reactable && picker?.id === m.id) e.preventDefault() }}
                className={`relative max-w-[75%] rounded-2xl px-3 py-2 text-sm shadow-sm ${reactable ? '[@media(hover:none)]:select-none [-webkit-touch-callout:none]' : ''} ${
                  out
                    ? 'bg-primary-600 text-white rounded-br-sm'
                    : 'bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 rounded-bl-sm'
                }`}
              >
                {out && m.senderType === 'bot' && (
                  <span className="block text-[10px] font-semibold uppercase tracking-wide opacity-75 mb-0.5">Bot</span>
                )}
                {out && m.senderType === 'user' && m.senderAgentId && (
                  <span className="block text-[10px] font-semibold opacity-75 mb-0.5" title="Lo escribió un agente de IA conectado por MCP">
                    {m.senderAgent ? agentName(m.senderAgent, m.senderAgentName) : (m.senderAgentName || 'Agente IA')}{m.senderUser ? ` (agente de ${m.senderUser.name})` : ''}
                  </span>
                )}
                {out && m.senderType === 'user' && !m.senderAgentId && m.senderUser && (
                  <span className="block text-[10px] font-semibold opacity-75 mb-0.5">{m.senderUser.name}</span>
                )}
                {out && m.senderType === 'client' && (
                  <span className="block text-[10px] font-semibold opacity-75 mb-0.5" title="Lo respondió el cliente desde su portal">
                    {m.senderPortalContact?.name || m.senderPortalContact?.email || 'Cliente'} (cliente, desde el portal)
                  </span>
                )}
                {out && m.senderType === 'app_echo' && (
                  <span className="block text-[10px] font-semibold uppercase tracking-wide opacity-75 mb-0.5" title="Enviado a mano desde la app/WhatsApp Web del número, no desde BlissTracker">WhatsApp</span>
                )}
                {m.reactionEmoji ? (
                  <p className="whitespace-pre-wrap break-words leading-snug">
                    <span className="text-base align-middle mr-1">{m.reactionEmoji}</span>
                    <span className={out ? 'text-primary-100' : 'text-gray-500 dark:text-gray-400'}>
                      Reaccionó{m.reactionTo?.content ? ` a: "${m.reactionTo.content.slice(0, 80)}"` : ' a un mensaje'}
                    </span>
                  </p>
                ) : (
                  <>
                    {m.media && <MediaContent media={m.media} />}
                    {m.content && <p className="whitespace-pre-wrap break-words leading-snug">{m.content}</p>}
                  </>
                )}
                <div className={`flex items-center gap-1 justify-end mt-1 text-[10px] ${out ? 'text-primary-100' : 'text-gray-400 dark:text-gray-500'}`}>
                  <span>{timeLabel(m.createdAt)}</span>
                  {out && <StatusTicks status={m.status} />}
                </div>
                {hasReactions && (
                  <ReactionBadge slot={slot} out={out} onRemoveOwn={reactable && ownEmoji ? () => react(m, '') : null} />
                )}
                {picker?.id === m.id && (
                  <WhatsappReactionPicker
                    current={ownEmoji}
                    placement={picker.placement}
                    align={out ? 'right' : 'left'}
                    onSelect={emoji => react(m, emoji)}
                    onCopy={m.content && window.matchMedia?.('(hover: none)').matches
                      ? () => navigator.clipboard?.writeText(m.content).catch(() => {})
                      : null}
                    onClose={closePicker}
                  />
                )}
              </div>
            </div>
            {reactError?.id === m.id && (
              <p className={`text-[11px] text-red-500 dark:text-red-400 mb-1.5 -mt-0.5 ${out ? 'text-right' : 'text-left'}`}>{reactError.text}</p>
            )}
          </div>
        )
      })}
      <div ref={bottomRef} />
    </div>
  )
}
