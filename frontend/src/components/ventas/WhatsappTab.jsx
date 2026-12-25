import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import api from '../../api/client'
import { notifyNavCountsChanged } from '../../hooks/useNavCounts'
import { useAuth } from '../../context/AuthContext'
import { connectSocket } from '../../lib/socket'
import { fetchLatestMessages, mergeMessages, removeMessages, applyReactionResult, postReaction, isOtherScope } from '../../lib/whatsappRealtime'
import LoadingSpinner from '../LoadingSpinner'
import WhatsappConnectForm from './WhatsappConnectForm'
import WhatsappConversationList, { CONVERSATION_FILTERS } from './WhatsappConversationList'
import WhatsappLinkContactModal from './WhatsappLinkContactModal'
import WhatsappMessageList from './WhatsappMessageList'
import WhatsappMessageInput from './WhatsappMessageInput'
import WhatsappBotToggle from './WhatsappBotToggle'
import WhatsappBotConfigModal from './WhatsappBotConfigModal'
import WhatsappTemplateManager from './WhatsappTemplateManager'
import WhatsappAutomationManager from './WhatsappAutomationManager'
import WhatsappHealthBanner from './WhatsappHealthBanner'
import WhatsappAppActivityBanner from './WhatsappAppActivityBanner'
import WhatsappAttributionBadge from './WhatsappAttributionBadge'
import HowToButton from '../HowToButton'
import { Ban, MessageCircle, Search, X } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000

function isWindowExpired(conversation) {
  if (!conversation?.lastInboundAt) return true
  return Date.now() - new Date(conversation.lastInboundAt).getTime() > SESSION_WINDOW_MS
}

// Inbox de WhatsApp — Fase 1 del plan: conectar, ver y responder. Fase 2
// (embebido en el Lead) vive en WhatsappLeadCard; acá es un tab propio dentro
// de Ventas, como el resto de las secciones. Bot (Fase 4): WhatsappBotToggle.
// También es la bandeja del WhatsApp de un proyecto (pages/WhatsappProyectos.jsx),
// según el ámbito de context/WhatsappScopeContext.jsx: ahí no hay leads,
// contactos, atribución ni automatizaciones, y los permisos son del proyecto.
// `showToolbarActions` = false cuando la pantalla ya tiene sus pestañas de Bot y
// Configuración.
export default function WhatsappTab({ onOpenLead, showToolbarActions = true }) {
  const { basePath, isSales, projectId, canConfigure: scopeCanConfigure, canManageNumber: scopeCanManage } = useWhatsappScope()
  const { user } = useAuth()
  // Ventas: el bot y las plantillas son del equipo comercial; el número, de un
  // admin. Un proyecto: su equipo o un admin para las dos cosas.
  const canConfigure = isSales ? Boolean(user?.isAdmin || user?.isSales) : Boolean(scopeCanConfigure)
  const canManageNumber = isSales ? Boolean(user?.isAdmin) : Boolean(scopeCanManage)
  const [loadingAccount, setLoadingAccount] = useState(true)
  const [account, setAccount] = useState(null)
  // Salud del webhook (y seguimiento de la app del celular, Coexistence) aparte de
  // `account`: varios efectos dependen de `account` y actualizarlo con cada
  // `whatsapp:health` recargaría las conversaciones.
  const [health, setHealth] = useState(null)
  const [showConnectForm, setShowConnectForm] = useState(false)
  const [botConfig, setBotConfig] = useState(null)
  const [showBotConfig, setShowBotConfig] = useState(false)
  const [showTemplates, setShowTemplates] = useState(false)
  const [showAutomation, setShowAutomation] = useState(false)

  const [conversations, setConversations] = useState([])
  const [loadingConversations, setLoadingConversations] = useState(false)
  const [linkingConversation, setLinkingConversation] = useState(null)
  const [activeId, setActiveId] = useState(null)
  const [activeConversation, setActiveConversation] = useState(null)
  const [messages, setMessages] = useState([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [search, setSearch] = useState('')
  const [viewingBlocked, setViewingBlocked] = useState(false)
  // Clave de CONVERSATION_FILTERS. Se filtra en el browser: listConversations
  // ya devuelve todas las conversaciones con lo que cada filtro necesita.
  const [filter, setFilter] = useState('all')
  // "Por vencer" depende del reloj, no solo de los datos: sin este tick un chat
  // no entraría al filtro (ni su cuenta regresiva bajaría) hasta el próximo refresco.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000)
    return () => clearInterval(t)
  }, [])

  const activeIdRef = useRef(null)
  activeIdRef.current = activeId
  const searchRef = useRef('')
  searchRef.current = search
  const viewingBlockedRef = useRef(false)
  viewingBlockedRef.current = viewingBlocked

  const loadAccount = useCallback(async () => {
    setLoadingAccount(true)
    try {
      const { data } = await api.get(`${basePath}/account`)
      setAccount(data)
      setHealth(data ? pickHealth(data) : null)
    } finally {
      setLoadingAccount(false)
    }
  }, [])

  // Busca por nombre/teléfono/empresa del contacto O por cualquier palabra
  // dentro de los mensajes de la conversación (resuelto server-side, ver
  // conversations.controller.js) — mantiene el filtro vigente (searchRef) en
  // cada refresco disparado por otros eventos (enviar mensaje, socket, etc).
  const loadConversations = useCallback(async () => {
    setLoadingConversations(true)
    try {
      const q = searchRef.current.trim()
      const params = { ...(q ? { q } : {}), ...(viewingBlockedRef.current ? { blocked: 'true' } : {}) }
      const { data } = await api.get(`${basePath}/conversations`, { params })
      setConversations(data)
    } finally {
      setLoadingConversations(false)
    }
  }, [])

  useEffect(() => { loadAccount() }, [loadAccount])
  useEffect(() => {
    if (!account) return
    api.get(`${basePath}/bot`).then(({ data }) => setBotConfig(data)).catch(() => {})
  }, [account])
  // Debounce de la búsqueda (300ms) — la carga inicial (search vacío al
  // conectar la cuenta) dispara sin esperar.
  useEffect(() => {
    if (!account) return
    const t = setTimeout(loadConversations, search ? 300 : 0)
    return () => clearTimeout(t)
  }, [account, search, viewingBlocked, loadConversations])

  const openConversation = useCallback(async (id) => {
    setActiveId(id)
    setLoadingMessages(true)
    setMessages([])
    try {
      const { data } = await api.get(`${basePath}/conversations/${id}/messages`)
      setActiveConversation(data.conversation)
      setMessages(data.messages)
      setHasMore(data.hasMore)
      await api.post(`${basePath}/conversations/${id}/read`)
      loadConversations() // refresca el punto de no-leído en la lista
      notifyNavCountsChanged() // y el número de la barra lateral y de la pestaña
    } finally {
      setLoadingMessages(false)
    }
  }, [loadConversations])

  // `?conversation=<id>`: llegar desde el aviso de la campana abre ese chat. El
  // parámetro se consume (se saca de la URL) para que recargar o volver no lo
  // reabra ni lo vuelva a marcar leído.
  const [searchParams, setSearchParams] = useSearchParams()
  const conversationParam = Number(searchParams.get('conversation')) || null
  useEffect(() => {
    if (!account || !conversationParam) return
    openConversation(conversationParam).catch(() => {})
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('conversation')
      return next
    }, { replace: true })
  }, [account, conversationParam, openConversation, setSearchParams])

  const loadMoreMessages = useCallback(async () => {
    if (!activeId || messages.length === 0) return
    setLoadingMore(true)
    try {
      const before = messages[0].id
      const { data } = await api.get(`${basePath}/conversations/${activeId}/messages`, { params: { before } })
      setMessages(prev => [...data.messages, ...prev])
      setHasMore(data.hasMore)
    } finally {
      setLoadingMore(false)
    }
  }, [activeId, messages])

  const handleSend = useCallback(async (content) => {
    const { data } = await api.post(`${basePath}/conversations/${activeId}/messages`, { content })
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    loadConversations()
  }, [activeId, loadConversations])

  // Adjuntos (Fase 3 del plan) — multipart, campo `file` + `caption` opcional.
  const handleSendMedia = useCallback(async (file, caption) => {
    const form = new FormData()
    form.append('file', file)
    if (caption) form.append('caption', caption)
    const { data } = await api.post(`${basePath}/conversations/${activeId}/media`, form)
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    loadConversations()
  }, [activeId, loadConversations])

  // Reaccionar a un mensaje (emoji '' = sacar la nuestra). Si falla, el error
  // lo muestra la lista debajo del mensaje.
  const handleReact = useCallback(async (message, emoji) => {
    const { data } = await postReaction(activeId, message.id, emoji, basePath)
    setMessages(prev => applyReactionResult(prev, data))
    loadConversations()
  }, [activeId, loadConversations])

  // Pin compartido (cualquiera con acceso a Ventas lo ve) — la conversación
  // se refleja en el orden en cuanto recarga la lista (backend ya ordena
  // fijados primero, ver listConversations).
  const handleTogglePin = useCallback(async (conversation) => {
    await api.patch(`${basePath}/conversations/${conversation.id}/pin`, { pinned: !conversation.pinnedAt })
    loadConversations()
  }, [loadConversations])

  // Spam/bloqueo — al bloquear la conversación desaparece de la bandeja
  // principal (o de la vista de spam si se desbloquea), así que si era la
  // activa se deselecciona (ya no está en la lista que se ve ahora).
  const handleToggleBlock = useCallback(async (conversation) => {
    const blocking = !conversation.isBlocked
    if (blocking && !window.confirm('¿Marcar este chat como spam? Se bloquea y el bot deja de responder ahí hasta que lo desbloquees.')) return
    await api.patch(`${basePath}/conversations/${conversation.id}/block`, { blocked: blocking })
    if (activeIdRef.current === conversation.id) {
      setActiveId(null)
      setActiveConversation(null)
    }
    loadConversations()
  }, [loadConversations])

  // Leído/no leído COMPARTIDO por el equipo (como "Marcar como no leído" de
  // WhatsApp). Marcar no leído la que tenés abierta la cierra: si quedara abierta,
  // el próximo mensaje que entre la volvería a marcar leída sola.
  const handleToggleRead = useCallback(async (conversation) => {
    if (conversation.unread) {
      await api.post(`${basePath}/conversations/${conversation.id}/read`)
    } else {
      await api.post(`${basePath}/conversations/${conversation.id}/unread`)
      if (activeIdRef.current === conversation.id) {
        setActiveId(null)
        setActiveConversation(null)
      }
    }
    loadConversations()
    notifyNavCountsChanged()
  }, [loadConversations])

  // Volver a la pestaña con un chat abierto: lo que entró mientras estabas en
  // otra pestaña recién ahora se vio (onMessage no lo marca si no se ve).
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== 'visible' || !activeIdRef.current) return
      api.post(`${basePath}/conversations/${activeIdRef.current}/read`)
        .then(() => { loadConversations(); notifyNavCountsChanged() })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [loadConversations])

  // Reabrir con plantilla (Fase 5 del plan) — único envío posible con la
  // ventana de 24hs vencida.
  const handleReopen = useCallback(async (templateId, variables) => {
    const { data } = await api.post(`${basePath}/conversations/${activeId}/reopen`, { templateId, variables })
    setMessages(prev => (prev.some(m => m.id === data.id) ? prev : [...prev, data]))
    loadConversations()
  }, [activeId, loadConversations])

  // Tiempo real: un solo listener para todo el tab (no hay concepto de "unirse
  // a un canal" como en el chat interno — WhatsApp emite directo a
  // workspace:<id>, ver backend/src/webhooks/whatsapp.webhook.js).
  useEffect(() => {
    if (!account) return
    const socket = connectSocket()
    if (!socket) return

    // El evento trae solo ids (ver lib/whatsappRealtime.js): el mensaje se pide.
    function onMessage(payload) {
      if (isOtherScope(payload, projectId)) return // el WhatsApp de otro ámbito
      const { conversationId } = payload
      if (conversationId === activeIdRef.current) {
        fetchLatestMessages(conversationId, basePath)
          .then(latest => {
            if (conversationId === activeIdRef.current) setMessages(prev => mergeMessages(prev, latest))
          })
          .catch(() => {})
        // El leído es de todo el equipo: un chat abierto en una pestaña que nadie
        // está mirando no puede marcarles leído lo que entra (ver onVisible).
        if (document.visibilityState === 'visible') {
          api.post(`${basePath}/conversations/${conversationId}/read`).catch(() => {})
          notifyNavCountsChanged()
        }
      }
      loadConversations()
    }
    // Reacciones reemplazadas o sacadas (ver lib/whatsappReactions.js).
    function onRemoved(payload) {
      if (isOtherScope(payload, projectId)) return
      const { conversationId, messageIds } = payload
      if (conversationId === activeIdRef.current) setMessages(prev => removeMessages(prev, messageIds))
      loadConversations()
    }
    // Otra persona del equipo leyó o marcó como no leído un chat.
    function onRead(payload) { if (!isOtherScope(payload, projectId)) loadConversations() }
    function onStatus(payload) {
      if (isOtherScope(payload, projectId)) return
      const { waMessageId, status } = payload
      setMessages(prev => prev.map(m => (m.waMessageId === waMessageId ? { ...m, status } : m)))
    }
    // Cambio del toggle bot/humano/agente hecho desde otro lado (otra persona
    // o un agente de IA por MCP).
    function onBot(payload) {
      if (isOtherScope(payload, projectId)) return
      const { conversationId, botEnabled, agentControl, agentControlName, botStoppedReason, botNote } = payload
      if (conversationId !== activeIdRef.current) return
      setActiveConversation(c => (c ? {
        ...c, botEnabled, agentControl: agentControl ?? null, agentControlName: agentControlName ?? null,
        botStoppedReason: botStoppedReason ?? null, botNote: botNote ?? null,
      } : c))
    }

    socket.on('whatsapp:message', onMessage)
    socket.on('whatsapp:messages-removed', onRemoved)
    socket.on('whatsapp:status', onStatus)
    socket.on('whatsapp:bot', onBot)
    socket.on('whatsapp:read', onRead)
    // El backend detectó que el webhook se cayó o volvió, o cambió el seguimiento de
    // la app del celular (services/whatsappWebhookHealth.service.js y whatsappAppActivity.service.js).
    function onHealth(payload) { if (!isOtherScope(payload, projectId)) setHealth(pickHealth(payload)) }
    socket.on('whatsapp:health', onHealth)
    return () => {
      socket.off('whatsapp:health', onHealth)
      socket.off('whatsapp:message', onMessage)
      socket.off('whatsapp:messages-removed', onRemoved)
      socket.off('whatsapp:status', onStatus)
      socket.off('whatsapp:bot', onBot)
      socket.off('whatsapp:read', onRead)
    }
  }, [account, loadConversations])

  // Abrir un chat lo marca leído y responderlo lo saca de "Sin responder": sin
  // la excepción de la conversación activa, desaparecería del filtro mientras
  // la estás usando (WhatsApp hace lo mismo: queda hasta que cambiás de chat).
  const activeFilter = CONVERSATION_FILTERS.find(f => f.key === filter) || CONVERSATION_FILTERS[0]
  const filterCounts = Object.fromEntries(
    CONVERSATION_FILTERS.map(f => [f.key, conversations.filter(c => f.match(c, now)).length]),
  )
  const visibleConversations = viewingBlocked
    ? conversations
    : conversations.filter(c => activeFilter.match(c, now) || c.id === activeId)

  if (loadingAccount) return <LoadingSpinner size="sm" className="py-10" />

  if (!account) {
    return (
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-8 text-center">
        <p className="mb-4"><Icon as={MessageCircle} size={40} className="inline-block text-gray-300 dark:text-gray-600" /></p>
        <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">Todavía no hay un WhatsApp conectado</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4 max-w-md mx-auto">
          {!isSales
            ? (canManageNumber
                ? 'Conectá el número del cliente desde la pestaña Configuración. El bot se puede entrenar y probar antes.'
                : 'Pedile a alguien del equipo del proyecto o a un admin que conecte el número del cliente.')
            : user?.isAdmin
              ? 'Conectá el número del workspace para ver y responder las conversaciones de los leads desde acá.'
              : 'Pedile a un admin del workspace que conecte un número de WhatsApp desde acá.'}
        </p>
        {isSales && canManageNumber && (
          <button onClick={() => setShowConnectForm(true)} className="px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 rounded-xl">
            Conectar WhatsApp
          </button>
        )}
        {showConnectForm && (
          <WhatsappConnectForm onClose={() => setShowConnectForm(false)} onConnected={(acc) => { setAccount(acc); setShowConnectForm(false) }} />
        )}
      </div>
    )
  }

  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60">
        <span className="text-sm text-gray-600 dark:text-gray-300 flex items-center gap-1.5">
          {account.displayPhoneNumber || account.phoneNumberId}
          {!account.pluginId && (
            <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400">
              Falta Plugin ID — no se puede responder
            </span>
          )}
          {isSales && <HowToButton topic="ventas.whatsapp" />}
        </span>
        <div className="flex items-center gap-3">
          {showToolbarActions && canConfigure && (
            <>
              <button onClick={() => setShowBotConfig(true)} className={`text-xs ${botConfig?.enabled ? 'text-primary-600 dark:text-primary-400' : 'text-gray-400 hover:text-primary-600 dark:hover:text-primary-400'}`}>
                Bot{botConfig?.enabled ? ' (activo)' : ''}
              </button>
              <button onClick={() => setShowTemplates(true)} className="text-xs text-gray-400 hover:text-primary-600 dark:hover:text-primary-400">
                Plantillas
              </button>
              {isSales && (
                <button onClick={() => setShowAutomation(true)} className="text-xs text-gray-400 hover:text-primary-600 dark:hover:text-primary-400">
                  Automatizaciones
                </button>
              )}
            </>
          )}
          {showToolbarActions && canManageNumber && (
            <>
              <button onClick={() => setShowConnectForm(true)} className="text-xs text-gray-400 hover:text-primary-600 dark:hover:text-primary-400">
                Editar
              </button>
              <button
                onClick={async () => {
                  if (!window.confirm('¿Desconectar este WhatsApp? Las conversaciones quedan guardadas, pero no se les puede responder hasta volver a conectar el número.')) return
                  await api.delete(`${basePath}/account`)
                  setAccount(null)
                  setConversations([])
                  setActiveId(null)
                }}
                className="text-xs text-gray-400 hover:text-red-600 dark:hover:text-red-400"
              >
                Desconectar
              </button>
            </>
          )}
        </div>
      </div>
      <WhatsappHealthBanner account={health} />
      <WhatsappAppActivityBanner account={health} onConfirmed={(data) => setHealth(pickHealth(data))} />
      {showConnectForm && (
        <WhatsappConnectForm
          initialAccount={account}
          onClose={() => setShowConnectForm(false)}
          onConnected={(acc) => { setAccount(acc); setShowConnectForm(false) }}
        />
      )}
      {showBotConfig && (
        <WhatsappBotConfigModal
          config={botConfig}
          onClose={() => setShowBotConfig(false)}
          onSaved={(data) => { setBotConfig(data); setShowBotConfig(false) }}
        />
      )}
      {showTemplates && <WhatsappTemplateManager onClose={() => setShowTemplates(false)} />}
      {isSales && showAutomation && <WhatsappAutomationManager onClose={() => setShowAutomation(false)} />}

      <div className="flex h-[70vh]">
        <div className="w-72 flex-shrink-0 border-r border-gray-100 dark:border-gray-700 flex flex-col">
          <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0 flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <span className="absolute inset-y-0 left-2.5 flex items-center text-gray-400 text-sm pointer-events-none"><Icon as={Search} size={14} /></span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar en los chats..."
                className="w-full pl-8 pr-7 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700/50 text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute inset-y-0 right-2 flex items-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xs"
                  title="Limpiar búsqueda"
                >
                  <Icon as={X} size={16} />
                </button>
              )}
            </div>
            <button
              onClick={() => { setViewingBlocked(v => !v); setActiveId(null); setActiveConversation(null) }}
              title={viewingBlocked ? 'Volver a los chats' : 'Ver spam'}
              className={`shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-sm transition-colors ${
                viewingBlocked
                  ? 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400'
                  : 'text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-gray-600 dark:hover:text-gray-300'
              }`}
            >
              {viewingBlocked ? '←' : <Icon as={Ban} size={15} />}
            </button>
          </div>
          {!viewingBlocked && (
            <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0 flex items-center gap-1.5 flex-wrap">
              {CONVERSATION_FILTERS.map(f => ({ ...f, count: f.key === 'all' ? 0 : filterCounts[f.key] })).map(f => (
                <button
                  key={f.key}
                  title={f.title}
                  onClick={() => setFilter(f.key)}
                  className={`text-xs px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 transition-colors ${
                    filter === f.key
                      ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400'
                      : 'bg-gray-100 dark:bg-gray-700/50 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700'
                  }`}
                >
                  {f.label}
                  {f.count > 0 && <span className="text-[10px] font-bold">{f.count}</span>}
                </button>
              ))}
            </div>
          )}
          {loadingConversations && conversations.length === 0 ? (
            <LoadingSpinner size="sm" className="flex-1 py-10" />
          ) : (
            <WhatsappConversationList
              conversations={visibleConversations}
              filter={viewingBlocked ? 'all' : filter}
              now={now}
              activeId={activeId}
              onSelect={openConversation}
              onLinkContact={isSales ? setLinkingConversation : undefined}
              onOpenLead={isSales ? onOpenLead : undefined}
              onTogglePin={handleTogglePin}
              onToggleBlock={handleToggleBlock}
              onToggleRead={handleToggleRead}
              search={search}
              viewingBlocked={viewingBlocked}
            />
          )}
        </div>

        <div className="flex-1 flex flex-col min-w-0">
          {activeId ? (
            <>
              <div className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800 dark:text-gray-200 truncate">
                    {activeConversation?.contact?.name || activeConversation?.contactName || activeConversation?.phoneE164}
                  </p>
                  <p className="text-xs text-gray-400 dark:text-gray-500 truncate">
                    {activeConversation?.contact?.company?.name ? `${activeConversation.contact.company.name} · ` : ''}
                    {activeConversation?.phoneE164}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isSales && activeConversation && (
                    <WhatsappAttributionBadge
                      key={activeConversation.id}
                      conversation={activeConversation}
                      onChanged={(attribution) => setActiveConversation(c => (c ? { ...c, attribution } : c))}
                    />
                  )}
                  {!activeConversation?.isBlocked && (
                    <WhatsappBotToggle
                      conversationId={activeConversation?.id}
                      botEnabled={activeConversation?.botEnabled}
                      agentControl={activeConversation?.agentControl}
                      agentControlName={activeConversation?.agentControlName}
                      botStoppedReason={activeConversation?.botStoppedReason}
                      botNote={activeConversation?.botNote}
                      workspaceBotEnabled={botConfig?.enabled}
                      onChanged={(botEnabled, agentControl, agentControlName, extra) => setActiveConversation(c => ({ ...c, botEnabled, agentControl, agentControlName, ...extra }))}
                    />
                  )}
                  {activeConversation && !activeConversation.isBlocked && (
                    <button
                      onClick={() => handleToggleRead({ id: activeConversation.id, unread: false })}
                      title="Vuelve a aparecer como no leído para todo el equipo"
                      className="shrink-0 text-xs px-2.5 py-1.5 rounded-lg font-medium bg-gray-50 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"
                    >
                      Marcar como no leído
                    </button>
                  )}
                  {activeConversation && (
                    <button
                      onClick={() => handleToggleBlock(activeConversation)}
                      className={`shrink-0 text-xs px-2.5 py-1.5 rounded-lg font-medium ${
                        activeConversation.isBlocked
                          ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40'
                          : 'bg-gray-50 dark:bg-gray-700/40 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                      }`}
                    >
                      {activeConversation.isBlocked ? 'Desbloquear' : 'Marcar como spam'}
                    </button>
                  )}
                  {isSales && activeConversation?.leadId && (
                    <button
                      onClick={() => onOpenLead?.(activeConversation.leadId)}
                      className="shrink-0 text-xs px-2.5 py-1.5 rounded-lg bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-400 hover:bg-primary-100 dark:hover:bg-primary-900/40 font-medium"
                    >
                      Abrir lead
                    </button>
                  )}
                </div>
              </div>
              <WhatsappMessageList
                messages={messages} loading={loadingMessages} loadingMore={loadingMore} hasMore={hasMore} onLoadMore={loadMoreMessages}
                onReact={handleReact} canReact={!isWindowExpired(activeConversation)}
              />
              <WhatsappMessageInput onSend={handleSend} onSendMedia={handleSendMedia} onReopen={handleReopen} windowExpired={isWindowExpired(activeConversation)} />
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <p className="text-sm text-gray-400 dark:text-gray-500">Elegí una conversación para ver los mensajes</p>
            </div>
          )}
        </div>
      </div>

      {linkingConversation && (
        <WhatsappLinkContactModal
          conversation={linkingConversation}
          onClose={() => setLinkingConversation(null)}
          onLinked={() => { setLinkingConversation(null); loadConversations() }}
        />
      )}
    </div>
  )
}

// Lo que usan los banners de la bandeja: viene igual en GET /whatsapp/account y en
// el evento `whatsapp:health` (healthPayload en whatsappWebhookHealth.service.js).
function pickHealth(src) {
  return {
    webhookHealth: src.webhookHealth,
    lastWebhookAt: src.lastWebhookAt,
    disconnectReason: src.disconnectReason ?? null,
    coexistence: Boolean(src.coexistence),
    lastAppActivityAt: src.lastAppActivityAt ?? null,
  }
}
