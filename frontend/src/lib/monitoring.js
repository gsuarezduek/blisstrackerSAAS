// Monitoreo de errores con Sentry (auditoría 9.1). Apagado si no hay `VITE_SENTRY_DSN`:
// sin DSN ni siquiera se descarga el SDK (va en un chunk aparte con `import()`).
//
// Sin datos personales: `sendDefaultPii: false` y todo evento pasa por
// `lib/monitoringScrub.js` (espejo del backend). Sin tracing ni replay: solo errores.
// El release es el commit que buildea Vercel (`__APP_RELEASE__`, ver vite.config.js).
// Lo que se reporta: errores no atrapados y promesas rechazadas (integraciones
// globales del SDK) y lo que toma el ErrorBoundary de App.jsx.
import { scrubEvent, scrubBreadcrumb } from './monitoringScrub'

let sentry = null

/* global __APP_RELEASE__ */
const release = typeof __APP_RELEASE__ !== 'undefined' && __APP_RELEASE__ ? __APP_RELEASE__ : undefined

export async function initMonitoring({ dsn = import.meta.env.VITE_SENTRY_DSN, load = () => import('./sentryClient') } = {}) {
  if (!dsn || sentry) return Boolean(sentry)
  try {
    const sdk = await load()
    sdk.init({
      dsn,
      environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
      release,
      sendDefaultPii: false,
      beforeSend: scrubEvent,
      beforeBreadcrumb: scrubBreadcrumb,
    })
    sentry = sdk
    return true
  } catch {
    return false // sin monitoreo, la app sigue igual
  }
}

/** Reporta un error (ej. desde el ErrorBoundary). Nunca lanza. */
export function captureError(err, { componentStack } = {}) {
  if (!sentry) return
  try {
    sentry.captureException(err, componentStack ? { contexts: { react: { componentStack } } } : undefined)
  } catch { /* el monitoreo nunca rompe lo que monitorea */ }
}

export function _reset() { sentry = null }
