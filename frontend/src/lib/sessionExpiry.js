import { loginPathFor } from '../utils/postLoginPath'

/**
 * Sesión vencida sin perder la pantalla (auditoría 6.2).
 *
 * Antes, cualquier 401 borraba el token y recargaba en /login: lo que estuviera
 * a medio escribir se perdía. Ahora, cuando el middleware `auth` del backend
 * rechaza la sesión (`code` SESSION_INVALID / SESSION_EXPIRED / SESSION_MAX_AGE),
 * el pedido queda en espera, se avisa una vez (`bliss:session-expired`) y
 * SessionExpiredModal pide reingresar ahí mismo. Al reingresar, `resumeSession`
 * guarda el token nuevo y reintenta los pedidos en espera; nada se recarga.
 * Si la persona prefiere ir al login, `abandonSession` hace lo de antes (con
 * `?next=` para volver adonde estaba).
 *
 * Los 401 de credenciales (contraseña mal en un login) no traen esos códigos:
 * esos los maneja quien llamó.
 */
export const SESSION_CODES = ['SESSION_INVALID', 'SESSION_EXPIRED', 'SESSION_MAX_AGE']

let waiters = []
let expired = false

export function isSessionExpired() { return expired }

/** Un pedido rechazado por sesión vencida espera acá. Resuelve con el token nuevo. */
export function waitForSession() {
  const p = new Promise((resolve, reject) => waiters.push({ resolve, reject }))
  if (!expired) {
    expired = true
    window.dispatchEvent(new CustomEvent('bliss:session-expired'))
  }
  return p
}

/** Reingresó (en esta pestaña o en otra): guarda el token y destraba los pedidos. */
export function resumeSession(token) {
  if (token) localStorage.setItem('token', token)
  expired = false
  const pending = waiters
  waiters = []
  pending.forEach(w => w.resolve(token))
  window.dispatchEvent(new CustomEvent('bliss:session-resumed'))
}

/** Prefiere ir al login: como antes, pero recordando dónde estaba. */
export function abandonSession() {
  const pending = waiters
  waiters = []
  expired = false
  localStorage.removeItem('token')
  pending.forEach(w => w.reject(new Error('session abandoned')))
  window.location.href = loginPathFor(window.location)
}

// Otra pestaña reingresó: el token nuevo llega por `storage` y destraba esta.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key === 'token' && e.newValue && expired) resumeSession(null)
  })
}

// Solo para tests.
export function __resetSessionExpiry() { waiters = []; expired = false }
