/**
 * Monitoreo de errores con Sentry (auditoría 9.1). Apagado si no hay `SENTRY_DSN`:
 * sin DSN no se carga el SDK y `captureError` no hace nada, así desarrollo y tests
 * no mandan nada a ningún lado.
 *
 * Qué se reporta:
 * - los 5xx del manejador de errores de `app.js` (un 4xx es una respuesta esperable);
 * - un cron que lanza (`lib/cronLock.js#runCron`);
 * - `uncaughtException` / `unhandledRejection` (`lib/processHandlers.js`). Las
 *   integraciones propias del SDK para esos dos eventos van APAGADAS: cambian cómo
 *   termina el proceso, y de eso ya se encargan processHandlers + el cierre ordenado.
 *
 * Sin datos personales: `sendDefaultPii: false` y todo evento pasa por
 * `lib/monitoringScrub.js`. Sin tracing ni OpenTelemetry (solo errores). El release
 * es el commit que deploya Railway (`RAILWAY_GIT_COMMIT_SHA`).
 */
const { scrubEvent, scrubBreadcrumb } = require('./monitoringScrub')

let Sentry = null

// OnUncaughtException / OnUnhandledRejection: cambian cómo termina el proceso (ver
// arriba). LocalVariablesAsync: copia las variables locales de cada frame (pueden
// traer cualquier dato de una persona) y prende el inspector de Node.
const DROPPED_INTEGRATIONS = ['OnUncaughtException', 'OnUnhandledRejection', 'LocalVariablesAsync']

function initMonitoring({ dsn = process.env.SENTRY_DSN, sdk } = {}) {
  if (!dsn || Sentry) return Boolean(Sentry)
  Sentry = sdk || require('@sentry/node')
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.NODE_ENV || 'development',
    release: process.env.RAILWAY_GIT_COMMIT_SHA || undefined,
    sendDefaultPii: false,
    skipOpenTelemetrySetup: true,
    integrations: defaults => defaults.filter(i => !DROPPED_INTEGRATIONS.includes(i.name)),
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  })
  return true
}

/**
 * Reporta un error. `req` aporta método, ruta (sin query), workspace e id de usuario;
 * `tags` lo que sirva para agrupar (ej. `{ cron: 'monthlyChain' }`). Nunca lanza.
 */
function captureError(err, { req, tags } = {}) {
  if (!Sentry) return
  try {
    Sentry.withScope(scope => {
      if (tags) scope.setTags(tags)
      if (req) {
        scope.setTag('route', `${req.method} ${(req.baseUrl || '') + (req.route?.path || req.path || '')}`)
        if (req.workspace?.id) scope.setTag('workspaceId', String(req.workspace.id))
        if (req.user?.userId) scope.setUser({ id: String(req.user.userId) })
        scope.setContext('request', { method: req.method, url: req.originalUrl?.split('?')[0] })
      }
      Sentry.captureException(err)
    })
  } catch { /* el monitoreo nunca rompe lo que monitorea */ }
}

/** Manda lo pendiente antes de salir (paso del cierre ordenado). */
async function flushMonitoring(timeoutMs = 2000) {
  if (!Sentry) return
  await Sentry.close(timeoutMs).catch(() => {})
}

module.exports = { initMonitoring, captureError, flushMonitoring, _reset: () => { Sentry = null } }
