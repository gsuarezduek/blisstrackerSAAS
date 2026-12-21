/**
 * Volver adonde estaba después de entrar (auditoría 6.4).
 *
 * Quien rebota al login (un guard de ruta, el aviso de sesión vencida) manda la
 * ruta en `/login?next=`. El login del subdominio la guarda en sessionStorage y
 * cruza al login central (otro dominio); al volver en la misma pestaña por
 * `/auth?code=`, AuthCallback la usa en vez de ir al inicio. sessionStorage es
 * del subdominio y de la pestaña: sobrevive a ese ida y vuelta y no viaja en
 * ninguna URL fuera del workspace.
 *
 * Solo rutas internas: empiezan con una sola "/", sin esquema ni "\", y nunca
 * las del propio login (evita el redirect abierto y los bucles).
 */
const KEY = 'postLoginPath'
const LOOP_PREFIXES = ['/login', '/auth', '/oauth']

export function safeNextPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2000) return null
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null
  if (/^\/[^?#]*:/.test(path) || /[\u0000-\u001f]/.test(path)) return null
  if (LOOP_PREFIXES.some(p => path.startsWith(p))) return null
  if (path === '/') return null
  return path
}

/** `/login?next=<ruta actual>` (o `/login` pelado si la ruta no vale la pena). */
export function loginPathFor({ pathname = '', search = '', hash = '' } = {}) {
  const next = safeNextPath(`${pathname}${search}${hash}`)
  return next ? `/login?next=${encodeURIComponent(next)}` : '/login'
}

export function rememberNextPath(path) {
  const safe = safeNextPath(path)
  try {
    if (safe) sessionStorage.setItem(KEY, safe)
    else sessionStorage.removeItem(KEY)
  } catch { /* sin storage: se entra al inicio */ }
}

/** La ruta guardada (validada de nuevo), y la borra. null si no hay. */
export function takeNextPath() {
  try {
    const path = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return safeNextPath(path)
  } catch { return null }
}
