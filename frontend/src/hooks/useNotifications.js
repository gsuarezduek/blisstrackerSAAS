import { useCallback, useEffect, useMemo, useState } from 'react'
import api from '../api/client'
import { useAuth } from '../context/AuthContext'
import { useWorkspace } from '../context/WorkspaceContext'
import { connectSocket } from '../lib/socket'
import { groupByTask } from '../lib/notificationDisplay'

// Notificaciones de la persona (`GET /api/notifications`). Mismo patrón que
// `useNavCounts`: Navbar se vuelve a montar en cada página, así que la lista vive en una
// caché de módulo, con un solo intervalo y un solo listener de socket.
//
// El socket es lo que las trae al momento: `notification:changed` lo emite el backend por
// cada notificación creada (lib/notificationEmitter.js) y `notification:new` cubre las que
// se actualizan en vez de crearse (un chat de WhatsApp con otro mensaje). Ninguno trae la
// notificación: se vuelve a pedir la lista. El polling queda de red de seguridad.
const TTL_MS = 60 * 1000
const POLL_MS = 120 * 1000
const SOCKET_DEBOUNCE_MS = 1000
const EVENT = 'bliss:notifications-changed'

let cache = null // { userId, slug, at, items }
let requestId = 0
let timer = null
let debounce = null
let subscribers = 0
// Lo marcado leído acá se respeta aunque una respuesta pedida antes diga lo contrario.
const readIds = new Set()

const publish = () => window.dispatchEvent(new CustomEvent(EVENT))

async function load(userId, slug) {
  const id = ++requestId
  try {
    const { data } = await api.get('/notifications')
    if (id !== requestId) return // llegó otra después, o cambió de persona
    const items = (Array.isArray(data) ? data : []).map(n => (readIds.has(n.id) ? { ...n, read: true } : n))
    cache = { userId, slug, at: Date.now(), items }
    publish()
  } catch { /* carga de fondo: se reintenta en la próxima vuelta */ }
}

export function refreshNotifications() {
  if (cache) load(cache.userId, cache.slug)
}

function onSocketEvent() {
  clearTimeout(debounce)
  debounce = setTimeout(refreshNotifications, SOCKET_DEBOUNCE_MS)
}

async function markRead(ids) {
  if (!cache || ids.length === 0) return
  ids.forEach(id => readIds.add(id))
  cache = { ...cache, items: cache.items.map(n => (readIds.has(n.id) ? { ...n, read: true } : n)) }
  publish()
  try {
    await api.post('/notifications/read', { ids })
  } catch {
    // No se guardó: vuelven a aparecer sin leer en la próxima carga. Sin pedirla acá,
    // porque "Para enterarte" las marcaría de nuevo y con la red caída sería un bucle.
    ids.forEach(id => readIds.delete(id))
  }
}

/** "Deshacer": vuelven a estar pendientes. Tira si no se pudo guardar, para poder avisarlo. */
async function markUnread(ids) {
  if (!cache || ids.length === 0) return
  await api.post('/notifications/unread', { ids })
  ids.forEach(id => readIds.delete(id))
  requestId += 1 // una lista pedida antes todavía las trae leídas
  const back = new Set(ids)
  cache = { ...cache, items: cache.items.map(n => (back.has(n.id) ? { ...n, read: false } : n)) }
  publish()
}

/** Solo para tests: la caché es de módulo y sobrevive entre casos. */
export function resetNotificationsCache() {
  cache = null
  requestId += 1
  clearTimeout(debounce)
  readIds.clear()
}

export default function useNotifications() {
  const { user } = useAuth()
  const { slug } = useWorkspace()
  const userId = user?.id
  const [, rerender] = useState(0)

  useEffect(() => {
    if (!userId || !slug) return
    const mine = cache && cache.userId === userId && cache.slug === slug
    if (!mine) { cache = null; readIds.clear() }
    if (!mine || Date.now() - cache.at > TTL_MS) load(userId, slug)

    const onChange = () => rerender(v => v + 1)
    window.addEventListener(EVENT, onChange)

    subscribers += 1
    if (!timer) timer = setInterval(refreshNotifications, POLL_MS)
    const socket = connectSocket()
    if (subscribers === 1) {
      socket?.on('notification:changed', onSocketEvent)
      socket?.on('notification:new', onSocketEvent)
      socket?.on('connect', onSocketEvent) // tras un corte puede haberse perdido algo
    }

    return () => {
      window.removeEventListener(EVENT, onChange)
      subscribers -= 1
      if (subscribers > 0) return
      clearInterval(timer)
      timer = null
      socket?.off('notification:changed', onSocketEvent)
      socket?.off('notification:new', onSocketEvent)
      socket?.off('connect', onSocketEvent)
    }
  }, [userId, slug])

  const items = cache && cache.userId === userId && cache.slug === slug ? cache.items : null
  const { count, hasInfo } = useMemo(() => ({
    // Filas, no avisos: tres comentarios en una tarea son una sola cosa para mirar.
    count: groupByTask((items || []).filter(n => !n.read && n.bucket === 'action')).length,
    hasInfo: (items || []).some(n => !n.read && n.bucket === 'info'),
  }), [items])

  return {
    items: items || [],
    loading: items === null,
    count,      // "Para vos" pendiente: el número de la barra
    hasInfo,    // hay algo nuevo en "Para enterarte": punto, sin número
    markRead: useCallback(markRead, []),
    markUnread: useCallback(markUnread, []),
  }
}
