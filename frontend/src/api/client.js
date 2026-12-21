import axios from 'axios'
import { isWorkspaceSubdomain, workspaceSlugFromHostname } from '../utils/domain'
import { SESSION_CODES, waitForSession } from '../lib/sessionExpiry'
import { loginPathFor } from '../utils/postLoginPath'

// Rutas que no requieren sesión (espejo de las rutas públicas de App.jsx). Un 401
// disparado en una de estas páginas (ej: AuthContext validando un JWT viejo/vencido
// que quedó en localStorage de una sesión anterior) no debe expulsar al visitante al
// login — la página en sí nunca pidió autenticación.
//
// Salieron /pricing, /blog, /soluciones/, /condiciones y /privacidad: esas páginas se
// fueron al sitio público (otro dominio) y acá ya no existen.
const PUBLIC_PATH_PREFIXES = [
  '/report/', '/report-print/', '/login', '/register', '/join', '/oauth', '/auth',
  '/oauth-result', '/forgot-password', '/reset-password', '/verify-email',
  '/proposal/', '/shared-folder/', '/shared-file/', '/baja/', '/suscripcion',
  '/confirmar-suscripcion/',
]

function isPublicPagePath(pathname = window.location.pathname) {
  return PUBLIC_PATH_PREFIXES.some(prefix => pathname.startsWith(prefix))
}

// Extrae el slug del workspace desde el hostname.
// En producción: 'bliss.blisstracker.app' → 'bliss'
// En local: 'bliss.localhost' → 'bliss'
// Sin subdominio (localhost pelado): el último login, o VITE_WORKSPACE_SLUG.
function getWorkspaceSlug() {
  return workspaceSlugFromHostname()
    || localStorage.getItem('workspaceSlug')
    || import.meta.env.VITE_WORKSPACE_SLUG
    || ''
}

const api = axios.create({
  baseURL: `${import.meta.env.VITE_API_URL}/api`,
})

api.interceptors.request.use(config => {
  const token = localStorage.getItem('token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  config.headers['X-Workspace'] = getWorkspaceSlug()
  return config
})

api.interceptors.response.use(
  res => res,
  err => {
    const config = err.config || {}
    if (err.response?.status === 401 && !config.skipAuthRedirect) {
      const code = err.response?.data?.code
      const sentSession = !!config.headers?.Authorization
      const inApp = isWorkspaceSubdomain() && !isPublicPagePath()
      // Venció la sesión con la que se estaba trabajando: no se recarga la página.
      // El pedido espera a que la persona reingrese (SessionExpiredModal) y se
      // reintenta con el token nuevo — ver lib/sessionExpiry.js.
      if (inApp && sentSession && SESSION_CODES.includes(code) && !config._sessionRetry) {
        return waitForSession().then(() => api.request({ ...config, _sessionRetry: true }))
      }
      // Sin sesión (o un 401 de sesión fuera de la app): como siempre. Nunca desde una
      // página pública (ej. el link de informe del cliente): ese 401 puede venir de un
      // JWT viejo que quedó en el navegador, no de que la página pida login.
      if (SESSION_CODES.includes(code) || code === 'NO_SESSION') {
        localStorage.removeItem('token')
        if (inApp) window.location.href = loginPathFor(window.location)
      }
    }
    // Pago vencido: el backend bloquea toda escritura. Empujamos a Facturación
    // para forzar la activación del plan (salvo que ya estemos ahí).
    if (err.response?.status === 402 && err.response?.data?.code === 'BILLING_PAST_DUE') {
      if (!window.location.pathname.startsWith('/billing')) {
        window.location.href = '/billing'
      }
    }
    // Workspace suspendido/cancelado: no es una sesión inválida (no tocar el token).
    // Avisamos a AuthContext, que ya está montado y puede no haberlo detectado si
    // la suspensión ocurrió después del chequeo inicial de /auth/me.
    if (err.response?.status === 402 && err.response?.data?.code === 'WORKSPACE_SUSPENDED') {
      window.dispatchEvent(new CustomEvent('bliss:workspace-suspended'))
    }
    return Promise.reject(err)
  }
)

export { getWorkspaceSlug }
export default api
