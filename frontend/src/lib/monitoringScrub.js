/**
 * Limpieza de los eventos que se mandan a Sentry (auditoría 9.1).
 *
 * Regla: a un tercero no le llegan datos personales ni secretos. Se manda lo que
 * hace falta para arreglar el error (tipo, mensaje, stack, ruta sin query, release)
 * y nada más:
 * - del request: método y URL **sin** query string. Fuera el cuerpo, los headers,
 *   las cookies y el query (ahí viajan los tokens de los links públicos y de OAuth);
 * - del usuario: solo el `id` numérico. Nada de email, nombre ni IP;
 * - en cualquier texto (mensajes, breadcrumbs, extra): emails, JWTs, `Bearer …` y
 *   claves que parecen secretas se reemplazan.
 * Espejo de `backend/src/lib/monitoringScrub.js`: mismos casos. Si cambia uno, cambia el otro.
 */

const EMAIL_RE  = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const JWT_RE    = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
// Claves cuyo valor no se manda nunca, se llame como se llame el objeto que las trae.
const SECRET_KEY_RE = /pass|secret|token|authorization|cookie|api[-_]?key|email|cuit|dni|cbu|phone|telefono/i

const MAX_DEPTH = 6

function scrubString(s) {
  if (typeof s !== 'string') return s
  return s.replace(JWT_RE, '[token]').replace(BEARER_RE, 'Bearer [token]').replace(EMAIL_RE, '[email]')
}

/** URL sin query ni fragmento (y con lo que quede, limpio). */
function stripQuery(url) {
  if (typeof url !== 'string') return url
  return scrubString(url.split(/[?#]/)[0])
}

function scrubValue(value, depth = 0) {
  if (typeof value === 'string') return scrubString(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) return value.map(v => scrubValue(v, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY_RE.test(k) ? '[filtrado]' : scrubValue(v, depth + 1)
  }
  return out
}

function scrubBreadcrumb(crumb) {
  if (!crumb) return crumb
  const out = { ...crumb }
  if (out.message) out.message = scrubString(out.message)
  if (out.data) {
    out.data = scrubValue(out.data)
    for (const k of ['url', 'from', 'to']) if (typeof out.data[k] === 'string') out.data[k] = stripQuery(out.data[k])
  }
  return out
}

function scrubEvent(event) {
  if (!event) return event
  const out = { ...event }
  if (out.request) {
    out.request = { method: out.request.method, url: stripQuery(out.request.url) }
  }
  out.user = out.user?.id != null ? { id: String(out.user.id) } : undefined
  if (out.message) out.message = scrubString(out.message)
  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map(v => ({
        ...v,
        value: scrubString(v.value),
        // Las variables locales de los frames pueden traer cualquier cosa.
        stacktrace: v.stacktrace && {
          ...v.stacktrace,
          frames: v.stacktrace.frames?.map(f => { const { vars, ...rest } = f; return rest }),
        },
      })),
    }
  }
  if (out.extra) out.extra = scrubValue(out.extra)
  if (out.contexts) out.contexts = scrubValue(out.contexts)
  if (out.tags) out.tags = scrubValue(out.tags)
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.map(scrubBreadcrumb)
  return out
}

export { scrubEvent, scrubBreadcrumb, scrubString, stripQuery }
