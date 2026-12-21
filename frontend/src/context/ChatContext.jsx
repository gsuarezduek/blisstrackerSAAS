import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import api from '../api/client'
import { useAuth } from './AuthContext'
import { connectSocket, disconnectSocket } from '../lib/socket'
import { getChatSoundPref, setChatSoundPref, playChatNotificationSound } from '../lib/chatSound'
import { applyUnread, applyRead, applyMention } from '../lib/chatChannelPatches'

// Las recargas que quedan (canal desconocido, reconexión) se juntan en una sola.
export const RELOAD_DEBOUNCE_MS = 400

const ChatContext = createContext(null)

// Único punto que trae la lista de canales + no-leídos/menciones y mantiene el
// socket vivo — Navbar (badge) y la página de Chat (sidebar) leen de acá en vez
// de duplicar el fetch cada uno. También decide cuándo sonar una notificación
// (preferencia `soundPref`, ver lib/chatSound.js) — vive acá y no en ChatWidget
// porque es el único lugar que escucha los eventos de socket sin importar si el
// panel del chat está abierto ni en qué canal.
export function ChatProvider({ children }) {
  const { user } = useAuth()
  const [channels, setChannels] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [soundPref, setSoundPrefState] = useState(() => getChatSoundPref(user?.id))
  const channelsRef = useRef(channels)
  const soundPrefRef = useRef(soundPref)

  useEffect(() => { channelsRef.current = channels }, [channels])
  useEffect(() => { soundPrefRef.current = soundPref }, [soundPref])
  useEffect(() => { setSoundPrefState(getChatSoundPref(user?.id)) }, [user?.id])

  const setSoundPref = useCallback((value) => {
    if (!user?.id) return
    setChatSoundPref(user.id, value)
    setSoundPrefState(value)
  }, [user?.id])

  const loadChannels = useCallback(() => {
    return api.get('/chat/channels').then(r => {
      channelsRef.current = r.data // los eventos que lleguen antes del próximo render parten de acá
      setChannels(r.data)
      return r.data
    }).catch(() => {})
  }, [])

  // Canales por los que llegó un evento y que, recargada la lista, siguen sin
  // aparecer: son privados para esta persona. No se recarga más por ellos (se
  // olvidan al reconectar, por si mientras tanto le dieron acceso).
  const hiddenChannelsRef = useRef(new Set())
  const unknownChannelsRef = useRef(new Set())
  const reloadTimerRef = useRef(null)
  const scheduleReload = useCallback((unknownChannelId) => {
    if (unknownChannelId) unknownChannelsRef.current.add(unknownChannelId)
    clearTimeout(reloadTimerRef.current)
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null
      const asked = [...unknownChannelsRef.current]
      unknownChannelsRef.current.clear()
      loadChannels().then(list => {
        if (!list) return
        for (const id of asked) if (!list.some(c => c.id === id)) hiddenChannelsRef.current.add(id)
      })
    }, RELOAD_DEBOUNCE_MS)
  }, [loadChannels])
  useEffect(() => () => clearTimeout(reloadTimerRef.current), [])

  // Aplica un cambio a la lista; si el evento no alcanza (canal que esta pestaña no
  // conoce), recarga — una sola vez aunque lleguen varios seguidos.
  const applyOrReload = useCallback((fn, channelId) => {
    if (channelId && hiddenChannelsRef.current.has(channelId)) return
    const next = fn(channelsRef.current)
    if (!next) { scheduleReload(channelId); return }
    channelsRef.current = next
    setChannels(next)
  }, [scheduleReload])

  // Quien abre un canal lo marca leído acá además de en el backend: el `chat:read`
  // del socket hace lo mismo, pero así el badge se limpia aunque el socket no esté.
  const markChannelRead = useCallback((channelId) => {
    applyOrReload(list => applyRead(list, { channelId, lastReadAt: new Date().toISOString() }), channelId)
  }, [applyOrReload])

  useEffect(() => {
    if (!user) {
      disconnectSocket()
      hiddenChannelsRef.current.clear()
      setChannels([])
      setLoaded(false)
      return
    }

    loadChannels().finally(() => setLoaded(true))

    const socket = connectSocket()
    if (!socket) return

    // Auditoría 7.3: los eventos traen lo necesario y se aplican sobre la lista en
    // memoria (`lib/chatChannelPatches.js`). Antes cada evento re-traía la lista y un
    // mensaje generaba varias recargas en cada pestaña abierta del workspace.

    // `chat:unread` llega para TODO mensaje nuevo del workspace (no solo el
    // canal abierto) con { channelId, authorId, messageId, createdAt } — además es
    // la señal para el modo "favoritos": suena si el canal es de un proyecto
    // destacado y no es propio.
    function onUnread(payload = {}) {
      const { channelId, authorId } = payload
      applyOrReload(list => applyUnread(list, payload, user.id), channelId)
      if (soundPrefRef.current !== 'favorites' || !authorId || authorId === user.id) return
      const channel = channelsRef.current.find(c => c.id === channelId)
      if (channel?.starred) playChatNotificationSound()
    }

    // `chat:read` solo llega a las pestañas de esta persona (las otras se ponen al día).
    // Un backend anterior lo mandaba a todo el workspace con el `userId` de quien leyó:
    // la lectura de otra persona no limpia mis no leídos.
    function onRead(payload) {
      if (payload?.userId && payload.userId !== user.id) return
      applyOrReload(list => applyRead(list, payload), payload?.channelId)
    }

    // `notification:new` con type CHAT_MENTION solo llega al room privado de
    // cada usuario mencionado (el propio autor nunca se auto-menciona) — es la
    // señal para el modo "solo menciones". Las demás notificaciones no tocan el chat.
    function onNotificationNew(payload) {
      if (payload?.type !== 'CHAT_MENTION') return
      applyOrReload(list => applyMention(list, payload), payload.channelId)
      if (soundPrefRef.current === 'mentions') playChatNotificationSound()
    }

    // Tras una reconexión puede haberse perdido algo: se reconcilia con el backend.
    // La primera conexión no, que ya la cubre la carga de arriba.
    let connectedBefore = socket.connected
    function onConnect() {
      if (connectedBefore) { hiddenChannelsRef.current.clear(); scheduleReload() }
      connectedBefore = true
    }

    socket.on('chat:unread', onUnread)
    socket.on('chat:read', onRead)
    socket.on('notification:new', onNotificationNew)
    socket.on('connect', onConnect)

    return () => {
      socket.off('chat:unread', onUnread)
      socket.off('chat:read', onRead)
      socket.off('notification:new', onNotificationNew)
      socket.off('connect', onConnect)
    }
  }, [user?.id, loadChannels, applyOrReload, scheduleReload])

  const unreadChannelsCount = channels.filter(c => c.unreadCount > 0).length
  const mentionChannelsCount = channels.filter(c => c.mentionCount > 0).length

  return (
    <ChatContext.Provider value={{
      channels, loaded, loadChannels, markChannelRead,
      unreadChannelsCount, mentionChannelsCount,
      hasMentions: mentionChannelsCount > 0,
      hasUnread: unreadChannelsCount > 0,
      soundPref, setSoundPref,
    }}>
      {children}
    </ChatContext.Provider>
  )
}

export const useChat = () => useContext(ChatContext)
