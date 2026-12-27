import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Card, EmptyState, ErrorState, Icon, PrimaryButton, SecondaryButton, SkeletonList, useToast } from './portalUi'
import { portalWhatsappApi, apiUrl, errorMessage } from './portalWhatsappApi'
import { matchesSearch } from '../../utils/textSearch'

// Bandeja de WhatsApp del portal del cliente (Fase 6 de "WhatsApp por
// proyecto"): las conversaciones del número del proyecto. El cliente lee,
// responde texto dentro de la ventana de 24 h, toma una conversación (el bot
// deja de contestar ahí) o se la devuelve al bot con una nota. El portal no
// tiene socket: la lista y la conversación abierta se refrescan cada 12 s.
export const POLL_MS = 12000

const HANDLED_LABEL = { bot: 'La atiende el bot', team: 'La atiende una persona', agency: 'La atiende la agencia' }

function fmtTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay
    ? d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })
}

function preview(m) {
  if (!m) return 'Sin mensajes'
  if (m.reactionEmoji) return `Reaccionó ${m.reactionEmoji}`
  if (m.content) return m.content
  return m.mediaKind ? `[${m.mediaKind}]` : ''
}

function ConversationRow({ c, active, onOpen, brandPrimary }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(c.id)}
      aria-current={active ? 'true' : undefined}
      className={`w-full text-left px-4 py-3 border-b border-gray-100 transition-colors ${active ? 'bg-gray-50' : 'hover:bg-gray-50'}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-semibold text-sm text-gray-900 truncate flex-1">{c.contactName || c.phoneE164}</span>
        <span className="text-[11px] text-gray-400 shrink-0">{fmtTime(c.lastMessageAt)}</span>
      </div>
      <div className="flex items-center gap-2 mt-0.5">
        <span className="text-xs text-gray-500 truncate flex-1">{preview(c.lastMessage)}</span>
        {c.awaitingReply && (
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: brandPrimary }} title="Espera respuesta" />
        )}
      </div>
      <span className="text-[11px] text-gray-400">{HANDLED_LABEL[c.handledBy] || ''}</span>
    </button>
  )
}

function MessageBubble({ m }) {
  const out = m.direction === 'out'
  const media = m.media
  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm shadow-sm ${out ? 'bg-emerald-50 text-gray-900 rounded-br-sm' : 'bg-white text-gray-900 rounded-bl-sm border border-gray-100'}`}>
        {out && m.sender && <span className="block text-[11px] font-semibold text-emerald-700 mb-0.5">{m.sender}</span>}
        {media && media.kind === 'image' && (
          <a href={apiUrl(media.url)} target="_blank" rel="noreferrer">
            <img src={apiUrl(media.url)} alt={media.fileName || 'Imagen'} className="rounded-lg max-h-64 mb-1" loading="lazy" />
          </a>
        )}
        {media && media.kind !== 'image' && (
          <a href={apiUrl(media.url)} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-sm font-medium underline mb-1">
            <Icon name="file" className="w-4 h-4" /> {media.fileName || media.kind}
          </a>
        )}
        {m.reactionEmoji
          ? <p className="text-gray-500">Reaccionó {m.reactionEmoji}</p>
          : m.content && <p className="whitespace-pre-wrap break-words leading-snug">{m.content}</p>}
        <span className="block text-[10px] text-gray-400 text-right mt-0.5">{fmtTime(m.createdAt)}</span>
      </div>
    </div>
  )
}

function Conversation({ api, conversationId, brandPrimary, onBack, onChanged }) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [delegating, setDelegating] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const bottomRef = useRef(null)
  const lastId = data?.messages?.[data.messages.length - 1]?.id

  const load = useCallback(() => {
    return api.get(`/conversations/${conversationId}/messages`)
      .then(d => { setData(d); setError(null) })
      .catch(err => setError(errorMessage(err, 'No se pudo cargar la conversación')))
  }, [api, conversationId])

  useEffect(() => {
    setData(null)
    load()
    const t = setInterval(load, POLL_MS)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => { bottomRef.current?.scrollIntoView?.({ block: 'end' }) }, [lastId])

  async function send(e) {
    e.preventDefault()
    if (!text.trim() || sending) return
    setSending(true)
    try {
      await api.post(`/conversations/${conversationId}/messages`, { content: text.trim() })
      setText('')
      await load()
      onChanged()
    } catch (err) {
      toast(errorMessage(err, 'No se pudo enviar el mensaje'), 'warning')
    } finally { setSending(false) }
  }

  async function setBot(botEnabled) {
    setBusy(true)
    try {
      await api.patch(`/conversations/${conversationId}/bot`, { botEnabled, note: botEnabled ? note.trim() || undefined : undefined })
      toast(botEnabled ? 'Se la devolviste al bot' : 'Ahora la atendés vos: el bot no responde en esta conversación')
      setDelegating(false); setNote('')
      await load()
      onChanged()
    } catch (err) {
      toast(errorMessage(err, 'No se pudo cambiar quién la atiende'), 'warning')
    } finally { setBusy(false) }
  }

  if (error && !data) return <ErrorState message={error} onRetry={load} />
  if (!data) return <div className="p-4"><SkeletonList rows={4} /></div>

  const c = data.conversation
  const windowOpen = Boolean(c.sessionExpiresAt)

  return (
    <div className="flex flex-col h-full min-h-[28rem]">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100">
        <button type="button" onClick={onBack} className="md:hidden p-1 -ml-1 text-gray-500" aria-label="Volver a la lista">
          <Icon name="chevronLeft" className="w-5 h-5" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-sm text-gray-900 truncate">{c.contactName || c.phoneE164}</p>
          <p className="text-[11px] text-gray-500">{HANDLED_LABEL[c.handledBy]}</p>
        </div>
        {c.botEnabled
          ? <SecondaryButton className="!py-1.5 !px-3 text-xs" disabled={busy} onClick={() => setBot(false)}>Atenderla yo</SecondaryButton>
          : <SecondaryButton className="!py-1.5 !px-3 text-xs" disabled={busy} onClick={() => setDelegating(v => !v)}>Devolver al bot</SecondaryButton>}
      </div>

      {delegating && (
        <div className="px-4 py-3 border-b border-gray-100 bg-gray-50 space-y-2">
          <label className="block text-xs font-medium text-gray-600" htmlFor="wa-portal-note">Indicación para el bot (opcional)</label>
          <textarea
            id="wa-portal-note" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)}
            placeholder="Ej.: ya le pasé el presupuesto; si pregunta por plazos, decile 10 días"
            className="w-full text-sm rounded-xl border border-gray-300 px-3 py-2"
          />
          <div className="flex gap-2 justify-end">
            <SecondaryButton className="!py-1.5 !px-3 text-xs" onClick={() => setDelegating(false)}>Cancelar</SecondaryButton>
            <PrimaryButton brandPrimary={brandPrimary} className="!py-1.5 !px-3 text-xs" disabled={busy} onClick={() => setBot(true)}>Devolver al bot</PrimaryButton>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2 bg-[#f4f1ec]" style={{ maxHeight: '60vh' }}>
        {data.messages.length === 0 && <p className="text-sm text-gray-500 text-center py-6">Todavía no hay mensajes.</p>}
        {data.messages.map(m => <MessageBubble key={m.id} m={m} />)}
        <div ref={bottomRef} />
      </div>

      {windowOpen ? (
        <form onSubmit={send} className="flex items-end gap-2 px-3 py-3 border-t border-gray-100">
          <textarea
            rows={1} value={text} onChange={e => setText(e.target.value)} placeholder="Escribí una respuesta…"
            aria-label="Respuesta"
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) send(e) }}
            className="flex-1 resize-none text-sm rounded-xl border border-gray-300 px-3 py-2 max-h-32"
          />
          <PrimaryButton brandPrimary={brandPrimary} type="submit" disabled={sending || !text.trim()} className="!py-2">Enviar</PrimaryButton>
        </form>
      ) : (
        <p className="px-4 py-3 border-t border-gray-100 text-xs text-gray-500">
          Pasaron más de 24 h desde el último mensaje de esta persona: WhatsApp no deja responder con texto libre. Cuando vuelva a escribir, vas a poder contestarle.
        </p>
      )}
    </div>
  )
}

export default function PortalWhatsappInbox({ slug, token, requireReauth, brandPrimary }) {
  const api = useMemo(() => portalWhatsappApi(slug, token, requireReauth), [slug, token, requireReauth])
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [q, setQ] = useState('')

  const load = useCallback(() => {
    return api.get('/conversations')
      .then(d => { setRows(d); setError(null) })
      .catch(err => setError(errorMessage(err, 'No se pudo cargar la bandeja')))
  }, [api])

  useEffect(() => {
    load()
    const t = setInterval(load, POLL_MS)
    return () => clearInterval(t)
  }, [load])

  if (error && !rows) return <Card><ErrorState message={error} onRetry={load} /></Card>
  if (!rows) return <Card className="p-4"><SkeletonList rows={4} /></Card>
  if (rows.length === 0) {
    return <Card><EmptyState icon="chat" title="Todavía no hay conversaciones">Cuando alguien le escriba al WhatsApp de tu marca, la conversación aparece acá.</EmptyState></Card>
  }

  const filtered = q.trim() ? rows.filter(c => matchesSearch(`${c.contactName || ''} ${c.phoneE164} ${c.lastMessage?.content || ''}`, q)) : rows

  return (
    <Card className="overflow-hidden">
      <div className="md:grid md:grid-cols-[18rem_1fr]">
        <div className={`border-r border-gray-100 ${openId ? 'hidden md:block' : ''}`}>
          <div className="p-3 border-b border-gray-100">
            <input
              type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar" aria-label="Buscar conversaciones"
              className="w-full text-sm rounded-xl border border-gray-300 px-3 py-2"
            />
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {filtered.map(c => <ConversationRow key={c.id} c={c} active={c.id === openId} onOpen={setOpenId} brandPrimary={brandPrimary} />)}
            {filtered.length === 0 && <p className="text-sm text-gray-500 p-4">Nada coincide con la búsqueda.</p>}
          </div>
        </div>
        <div className={openId ? '' : 'hidden md:block'}>
          {openId
            ? <Conversation api={api} conversationId={openId} brandPrimary={brandPrimary} onBack={() => setOpenId(null)} onChanged={load} />
            : <EmptyState icon="chat" title="Elegí una conversación">Desde acá podés leerla, responder o devolvérsela al bot.</EmptyState>}
        </div>
      </div>
    </Card>
  )
}
