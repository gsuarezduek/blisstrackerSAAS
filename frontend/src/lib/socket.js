import { io } from 'socket.io-client'

// Singleton de socket.io-client para el chat en tiempo real. `connectSocket()`
// es idempotente: si ya hay una conexión viva la reutiliza (la llaman tanto
// ChatContext como cada apertura de canal en Chat.jsx, sin pisarse). Solo crea
// una nueva tras `disconnectSocket()` (logout), momento en que el token pudo
// haber cambiado.
let socket = null
let visibilityListenerAdded = false

// En una tablet/celular, cuando la pestaña pasa a background el navegador suspende
// los timers de JS y el socket puede terminar cayéndose (más margen de lo normal
// gracias al pingTimeout subido en el backend, pero no infinito). El propio
// socket.io-client reconecta solo con backoff, pero acá lo apuramos: apenas la
// pestaña vuelve a estar visible y el socket sigue caído, se fuerza `connect()` en
// vez de esperar el próximo intento programado — así el chat y la llamada de voz
// (VoiceCallContext hace un rejoin completo en el `connect` que esto dispara) se
// recuperan apenas el usuario vuelve, no unos segundos después.
function ensureVisibilityReconnect() {
  if (visibilityListenerAdded || typeof document === 'undefined') return
  visibilityListenerAdded = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && socket && !socket.connected) {
      socket.connect()
    }
  })
}

export function connectSocket() {
  if (socket) return socket
  const token = localStorage.getItem('token')
  if (!token) return null
  socket = io(import.meta.env.VITE_API_URL, {
    // Función y no objeto: se lee en cada intento de conexión, así una reconexión
    // usa el token vigente (cambiar la contraseña emite uno nuevo).
    auth: (cb) => cb({ token: localStorage.getItem('token') }),
    withCredentials: true,
  })
  socket.on('disconnect', onServerDisconnect)
  ensureVisibilityReconnect()
  return socket
}

// El servidor corta los sockets de una persona cuando cambia su rol, la desactivan
// o cambia la contraseña (backend/src/lib/socket.js `disconnectMemberSockets`). Ante
// ese corte socket.io-client NO reconecta solo; acá se reintenta una vez y el
// handshake decide: entra con el rol nuevo o queda afuera (`connect_error`, sin
// más reintentos automáticos).
export const SERVER_DISCONNECT_RETRY_MS = 1500
function onServerDisconnect(reason) {
  if (reason !== 'io server disconnect') return
  const current = socket
  setTimeout(() => {
    if (socket === current && socket && !socket.connected) socket.connect()
  }, SERVER_DISCONNECT_RETRY_MS)
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}
