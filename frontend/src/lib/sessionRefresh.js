import api from '../api/client'

/**
 * Renovación silenciosa de la sesión (auditoría 6.1). El token dura 12 h; si
 * falta poco para que venza y la persona usó la app hace poco, se pide uno nuevo
 * a `POST /auth/refresh` sin mostrar nada. El backend lo renueva hasta 30 días
 * desde el último ingreso real (lib/sessionToken.js): después, hay que entrar.
 *
 * Sin actividad no se renueva: una pestaña olvidada abierta no mantiene la
 * sesión viva para siempre. Varias pestañas comparten el token de localStorage:
 * antes de renovar se vuelve a leer (otra pestaña puede haberlo hecho ya), y
 * si dos renuevan a la vez los dos tokens sirven.
 */
export const REFRESH_BEFORE_MS = 60 * 60 * 1000   // renovar en la última hora
export const ACTIVE_WITHIN_MS  = 30 * 60 * 1000   // "hubo actividad" = en la última media hora
const CHECK_EVERY_MS = 60 * 1000

/** Lee los claims de un JWT sin verificarlo (eso lo hace el backend). null si no se puede. */
export function decodeToken(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '=')))
  } catch { return null }
}

/** ¿Toca renovar este token ahora? */
export function shouldRefresh(token, { now = Date.now(), lastActivity = now } = {}) {
  const claims = token && decodeToken(token)
  if (!claims?.exp) return false
  const expMs = claims.exp * 1000
  if (expMs <= now) return false                       // ya venció: el backend no lo renueva
  if (expMs - now > REFRESH_BEFORE_MS) return false    // falta mucho
  return now - lastActivity <= ACTIVE_WITHIN_MS
}

let inFlight = null

/** Renueva si corresponde. Devuelve el token nuevo, o null si no hizo falta o no se pudo. */
export async function refreshIfNeeded({ now = Date.now(), lastActivity = now } = {}) {
  if (inFlight) return inFlight
  const token = localStorage.getItem('token')
  if (!shouldRefresh(token, { now, lastActivity })) return null
  inFlight = api.post('/auth/refresh', null, { skipAuthRedirect: true })
    .then(({ data }) => {
      // Si mientras tanto se cerró la sesión (u otra pestaña entró con otra cuenta), no pisar.
      if (data?.token && localStorage.getItem('token') === token) localStorage.setItem('token', data.token)
      return data?.token ?? null
    })
    .catch(() => null) // 401 SESSION_MAX_AGE o red: el token actual sigue hasta su vencimiento
    .finally(() => { inFlight = null })
  return inFlight
}

/** Arranca el control (montado por AuthContext mientras hay sesión). Devuelve cómo pararlo. */
export function startSessionRefresh() {
  let lastActivity = Date.now()
  const onActivity = () => { lastActivity = Date.now() }
  const check = () => { refreshIfNeeded({ lastActivity }) }
  const onVisible = () => { if (document.visibilityState === 'visible') { onActivity(); check() } }
  const events = ['mousedown', 'keydown', 'scroll', 'touchstart']
  events.forEach(e => window.addEventListener(e, onActivity, { passive: true }))
  document.addEventListener('visibilitychange', onVisible)
  const timer = setInterval(check, CHECK_EVERY_MS)
  return () => {
    clearInterval(timer)
    events.forEach(e => window.removeEventListener(e, onActivity))
    document.removeEventListener('visibilitychange', onVisible)
  }
}
