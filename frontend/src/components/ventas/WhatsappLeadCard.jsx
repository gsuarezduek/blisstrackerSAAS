import { useState, useEffect, useCallback, useRef } from 'react'
import api from '../../api/client'
import { useFeatureFlag } from '../../hooks/useFeatureFlag'
import useMembers from '../../hooks/useMembers'
import { connectSocket } from '../../lib/socket'
import { fetchLatestMessages, mergeMessages, removeMessages, applyReactionResult, postReaction, isOtherScope } from '../../lib/whatsappRealtime'
import WhatsappMessageList from './WhatsappMessageList'
import WhatsappMessageInput from './WhatsappMessageInput'
import WhatsappBotToggle from './WhatsappBotToggle'

const card = 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden'
const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000

function isWindowExpired(conversation) {
  if (!conversation?.lastInboundAt) return true
  return Date.now() - new Date(conversation.lastInboundAt).getTime() > SESSION_WINDOW_MS
}

// Card autocontenida (mismo patrón que ResearchPanel/ProposalsPanel) que
// embebe la conversación de WhatsApp del contacto principal del lead — reusa
// tal cual el panel de mensajes de Fase 1 (WhatsappMessageList/Input), solo
// agrega la resolución lead → conversación y el responsable puntual (Fase 2
// del plan de WhatsApp). Requiere el feature flag `whatsapp` propio, además
// de `ventas` (ya validado por la página que renderiza a LeadDetail).
export default function WhatsappLeadCard({ leadId, lead, onChanged }) {
  const { enabled } = useFeatureFlag('whatsapp')
  const { members } = useMembers()

  const [loading, setLoading] = useState(true)
  const [hasAccount, setHasAccount] = useState(false)
  const [contact, setContact] = useState(null)
  const [conversation, setConversation] = useState(null)
  const [botConfig, setBotConfig] = useState(null)

  const [messages, setMessages] = useState([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [assigning, setAssigning] = useState(false)

  const conversationIdRef = useRef(null)
  conversationIdRef.current = conversation?.id || null

  const load = useCallback(async () => {
    if (!enabled) { setLoading(false); return }
    setLoading(true)
    try {
      const { data } = await api.get(`/ventas/leads/${leadId}/whatsapp`)
      setHasAccount(data.hasAccount)
      setContact(data.contact)
      setConversation(data.conversation)
      if (data.hasAccount) api.get('/whatsapp/bot').then(({ data: bc }) => setBotConfig(bc)).catch(() => {})
    } finally {
      setLoading(false)
    }
  }, [leadId, enabled])

  useEffect(() => { load() }, [load])

  const loadMessages = useCallback(async (conversationId) => {
    setLoadingMessages(true)
    try {
      const { data } = await api.get(`/whatsapp/conversations/${conversationId}/messages`)
      setMessages(data.messages)
      setHasMore(data.hasMore)
      await api.post(`/whatsapp/conversations/${conversationId}/read`)
    } finally {
      setLoadingMessages(false)
    }
  }, [])

  useEffect(() => {
    if (conversation?.id) loadMessages(conversation.id)
  }, [conversation?.id, loadMessages])

  const loadMoreMessages = useCallback(async () => {
    if (!conversation?.id || messages.length === 0) return
    setLoadingMore(true)
    try {
      const before = messages[0].id
      const { data } = await api.get(`/whatsapp/conversations/${conversation.id}/messages`, { params: { before } })
      setMessages(prev => [...data.messages, ...prev])
      setHasMore(data.hasMore)
    } finally {
      setLoadingMore(false)
    }
  }, [conversation?.id, messages])

  const handleSend = useCallback(async (content) => {
    const { data } = await api.post(`/whatsapp/conversations/${conversation.id}/messages`, { content })
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    onChanged?.() // refresca el timeline del lead (quedó una entrada liviana del mensaje)
  }, [conversation?.id, onChanged])

  // Adjuntos (Fase 3 del plan) — multipart, campo `file` + `caption` opcional.
  const handleSendMedia = useCallback(async (file, caption) => {
    const form = new FormData()
    form.append('file', file)
    if (caption) form.append('caption', caption)
    const { data } = await api.post(`/whatsapp/conversations/${conversation.id}/media`, form)
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    onChanged?.()
  }, [conversation?.id, onChanged])

  // Reaccionar a un mensaje (emoji '' = sacar la nuestra) — mismo criterio que WhatsappTab.
  const handleReact = useCallback(async (message, emoji) => {
    const { data } = await postReaction(conversation.id, message.id, emoji)
    setMessages(prev => applyReactionResult(prev, data))
  }, [conversation?.id])

  // Reabrir con plantilla (Fase 5 del plan) — único envío posible con la
  // ventana de 24hs vencida.
  const handleReopen = useCallback(async (templateId, variables) => {
    const { data } = await api.post(`/whatsapp/conversations/${conversation.id}/reopen`, { templateId, variables })
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    onChanged?.()
  }, [conversation?.id, onChanged])

  // Spam/bloqueo (mismo endpoint y criterio que WhatsappTab) — al bloquear se
  // fuerza botEnabled:false server-side, así que se refleja acá también.
  const handleToggleBlock = useCallback(async () => {
    const blocking = !conversation.isBlocked
    if (blocking && !window.confirm('¿Marcar este chat como spam? Se bloquea y el bot deja de responder ahí hasta que lo desbloquees.')) return
    const { data } = await api.patch(`/whatsapp/conversations/${conversation.id}/block`, { blocked: blocking })
    setConversation(c => ({ ...c, isBlocked: data.isBlocked, botEnabled: data.botEnabled, agentControl: data.isBlocked ? null : c.agentControl, agentControlName: data.isBlocked ? null : c.agentControlName }))
  }, [conversation])

  async function reassign(e) {
    const userId = e.target.value || null
    setAssigning(true)
    try {
      const { data } = await api.patch(`/whatsapp/conversations/${conversation.id}/assign`, { userId })
      setConversation(c => ({ ...c, assignedToId: data.assignedToId, assignedTo: data.assignedTo }))
    } finally {
      setAssigning(false)
    }
  }

  // Tiempo real: un solo listener acotado a la conversación de este lead
  // (mismo patrón que WhatsappTab, pero sin la lista de conversaciones).
  useEffect(() => {
    if (!conversation?.id) return
    const socket = connectSocket()
    if (!socket) return

    // El evento trae solo ids (ver lib/whatsappRealtime.js): el mensaje se pide.
    function onMessage(payload) {
      if (isOtherScope(payload)) return // el WhatsApp de un proyecto
      const { conversationId } = payload
      if (conversationId !== conversationIdRef.current) return
      fetchLatestMessages(conversationId)
        .then(latest => {
          if (conversationId === conversationIdRef.current) setMessages(prev => mergeMessages(prev, latest))
        })
        .catch(() => {})
      // El leído es de todo el equipo: si nadie mira esta pestaña, no se marca.
      if (document.visibilityState === 'visible') {
        api.post(`/whatsapp/conversations/${conversationId}/read`).catch(() => {})
      }
    }
    function onStatus(payload) {
      if (isOtherScope(payload)) return
      const { waMessageId, status } = payload
      setMessages(prev => prev.map(m => (m.waMessageId === waMessageId ? { ...m, status } : m)))
    }
    // Reacciones reemplazadas o sacadas (ver lib/whatsappReactions.js).
    function onRemoved(payload) {
      if (isOtherScope(payload)) return
      const { conversationId, messageIds } = payload
      if (conversationId === conversationIdRef.current) setMessages(prev => removeMessages(prev, messageIds))
    }
    function onBot(payload) {
      if (isOtherScope(payload)) return
      const { conversationId, botEnabled, agentControl, agentControlName, botStoppedReason, botNote } = payload
      if (conversationId !== conversationIdRef.current) return
      setConversation(c => (c ? {
        ...c, botEnabled, agentControl: agentControl ?? null, agentControlName: agentControlName ?? null,
        botStoppedReason: botStoppedReason ?? null, botNote: botNote ?? null,
      } : c))
    }

    socket.on('whatsapp:message', onMessage)
    socket.on('whatsapp:messages-removed', onRemoved)
    socket.on('whatsapp:status', onStatus)
    socket.on('whatsapp:bot', onBot)
    return () => {
      socket.off('whatsapp:message', onMessage)
      socket.off('whatsapp:messages-removed', onRemoved)
      socket.off('whatsapp:status', onStatus)
      socket.off('whatsapp:bot', onBot)
    }
  }, [conversation?.id])

  if (!enabled || loading || !hasAccount) return null

  const assignedToId = conversation?.assignedToId || lead?.ownerId || ''
  const activeMembers = members.filter(m => m.active)

  return (
    <div className={card}>
      <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 dark:border-gray-700">
        <h3 className="text-sm font-bold text-gray-900 dark:text-white">WhatsApp</h3>
        {conversation && (
          <div className="flex items-center gap-2">
            {!conversation.isBlocked && (
              <WhatsappBotToggle
                conversationId={conversation.id}
                botEnabled={conversation.botEnabled}
                agentControl={conversation.agentControl}
                agentControlName={conversation.agentControlName}
                botStoppedReason={conversation.botStoppedReason}
                botNote={conversation.botNote}
                workspaceBotEnabled={botConfig?.enabled}
                onChanged={(botEnabled, agentControl, agentControlName, extra) => setConversation(c => ({ ...c, botEnabled, agentControl, agentControlName, ...extra }))}
              />
            )}
            <button
              onClick={handleToggleBlock}
              className={`text-xs px-2 py-1 rounded-lg font-medium ${
                conversation.isBlocked
                  ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40'
                  : 'bg-gray-50 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
            >
              {conversation.isBlocked ? 'Desbloquear' : 'Spam'}
            </button>
            <select
              value={assignedToId}
              onChange={reassign}
              disabled={assigning}
              title="Responsable de esta conversación"
              className="text-xs px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50"
            >
              <option value="">Sin asignar</option>
              {activeMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
        )}
      </div>

      {!conversation ? (
        <p className="text-sm text-gray-400 dark:text-gray-500 px-5 py-4">
          {contact
            ? `${contact.name} todavía no escribió por WhatsApp.`
            : 'Este lead no tiene un contacto con teléfono vinculado — no hay con qué matchear una conversación de WhatsApp.'}
        </p>
      ) : (
        <div className="flex flex-col h-96">
          <WhatsappMessageList
            messages={messages} loading={loadingMessages} loadingMore={loadingMore} hasMore={hasMore} onLoadMore={loadMoreMessages}
            onReact={handleReact} canReact={!isWindowExpired(conversation)}
          />
          <WhatsappMessageInput onSend={handleSend} onSendMedia={handleSendMedia} onReopen={handleReopen} windowExpired={isWindowExpired(conversation)} />
        </div>
      )}
    </div>
  )
}
