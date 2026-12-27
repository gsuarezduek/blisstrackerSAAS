// WhatsApp del proyecto en el portal del cliente (Fase 6 de "WhatsApp por
// proyecto"). Corre después de clientPortalAuth y chequea las llaves en orden:
//   1. el portal tiene la sección prendida (ProjectClientPortal.whatsappEnabled);
//   2. el workspace tiene el flag `whatsapp_proyectos` y el proyecto la sección
//      WhatsApp prendida (lib/whatsappScope.js isScopeActive);
//   3. hay un contacto identificado (un token viejo sin contactId → 403
//      CONTACT_REQUIRED, que fuerza el re-login);
//   4. el contacto tiene el permiso de esta ruta (whatsappInbox o whatsappBot).
// Mismo patrón que assertContentAccess (contentPortal.controller.js). Deja
// req.waPortal = { workspaceId, projectId, contact, actor }.
const { isScopeActive } = require('../lib/whatsappScope')

const PERMISSION_LABEL = {
  whatsappInbox: 'ver y responder las conversaciones',
  whatsappBot: 'entrenar el bot',
}

/** ¿El portal muestra la sección WhatsApp? (llaves 1 y 2). */
async function portalWhatsappActive(portal) {
  if (!portal?.whatsappEnabled) return false
  return isScopeActive(portal.workspaceId, portal.projectId)
}

/** Qué puede hacer el contacto, o null si la sección no aplica. */
async function portalWhatsappAccess(portal, contact) {
  if (!contact || !(await portalWhatsappActive(portal))) return null
  const canInbox = contact.whatsappInbox === true
  const canBot = contact.whatsappBot === true
  return canInbox || canBot ? { canInbox, canBot } : null
}

/**
 * @param {'whatsappInbox'|'whatsappBot'|'any'} permission
 */
function requirePortalWhatsapp(permission) {
  return async (req, res, next) => {
    try {
      const portal = req.clientPortal
      if (!(await portalWhatsappActive(portal))) {
        return res.status(404).json({ error: 'WhatsApp no está habilitado en este portal', code: 'WHATSAPP_NOT_ENABLED' })
      }
      const contact = req.clientPortalContact
      if (!contact) return res.status(403).json({ error: 'Volvé a ingresar para usar WhatsApp', code: 'CONTACT_REQUIRED' })
      const allowed = permission === 'any'
        ? contact.whatsappInbox === true || contact.whatsappBot === true
        : contact[permission] === true
      if (!allowed) {
        const what = PERMISSION_LABEL[permission] || 'usar WhatsApp'
        return res.status(403).json({ error: `Tu usuario no tiene permiso para ${what}. Pedíselo a la agencia.`, code: 'WHATSAPP_PERMISSION' })
      }
      req.waPortal = {
        workspaceId: portal.workspaceId,
        projectId: portal.projectId,
        contact,
        actor: { type: 'portal', contact },
      }
      next()
    } catch (err) { next(err) }
  }
}

module.exports = { requirePortalWhatsapp, portalWhatsappAccess, portalWhatsappActive }
