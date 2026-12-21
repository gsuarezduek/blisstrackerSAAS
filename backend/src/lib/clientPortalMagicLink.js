const jwt = require('jsonwebtoken')
const { workspaceUrl } = require('./publicUrls')

// Ventana del link de acceso directo que va en los emails al cliente ("Pedir
// aprobación" y las respuestas del equipo en el hilo de una pieza): el contacto
// entra al portal sin código durante 72h desde el envío; pasado ese tiempo (o
// desde cualquier otra vía de entrada) sigue rigiendo el login OTP de siempre.
// El canje lo hace clientPortal.controller.js#magicLogin.
const MAGIC_LINK_TTL = '72h'

/** Token personal de acceso directo al portal, atado a un contacto. No se persiste. */
function signPortalMagicToken(portalId, contactId) {
  return jwt.sign(
    { purpose: 'client-portal-magic', portalId, contactId },
    process.env.JWT_SECRET,
    { expiresIn: MAGIC_LINK_TTL },
  )
}

/** Base del portal del cliente: `https://<workspace>.<dominio>/report/<slug del portal>`. */
function portalBaseUrl(workspaceSlug, portalSlug) {
  return workspaceUrl(workspaceSlug, `/report/${portalSlug}`)
}

/**
 * Link personal al portal con acceso directo. `params` se suman al query
 * (ej. `{ tab: 'contenido', piece: 12 }`); `mt` va siempre al final.
 */
function portalMagicUrl({ workspaceSlug, portalSlug, portalId, contactId, params = {} }) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
  }
  qs.set('mt', signPortalMagicToken(portalId, contactId))
  return `${portalBaseUrl(workspaceSlug, portalSlug)}?${qs.toString()}`
}

module.exports = { MAGIC_LINK_TTL, signPortalMagicToken, portalBaseUrl, portalMagicUrl }
