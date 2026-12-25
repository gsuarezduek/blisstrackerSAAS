const prisma = require('../../lib/prisma')
const { conversationScopeWhere } = require('../../lib/whatsappScope')

/**
 * La conversación de `:id`, solo si es del ámbito de la ruta (req.waScope, ver
 * middleware/whatsappScope.js): con el id solo, desde Ventas se podría leer o
 * responder el chat de otro cliente. Trae `account` (projectId y status) para
 * los avisos por socket y para saber si se le puede responder.
 */
async function assertConversation(req) {
  const conversation = await prisma.whatsappConversation.findFirst({
    where: { id: Number(req.params.id), ...conversationScopeWhere(req.workspace.id, req.waScope?.projectId ?? null) },
  })
  if (!conversation) {
    const err = new Error('Conversación no encontrada')
    err.status = 404
    err.expose = true // en producción el handler global oculta el mensaje de lo que no es expose
    throw err
  }
  return conversation
}

/** Lo que solo existe en Ventas (contactos, leads): 404 en otro ámbito. */
function assertSalesScope(req) {
  if (req.waScope?.projectId != null) {
    const err = new Error('No disponible en el WhatsApp de un proyecto')
    err.status = 404
    err.expose = true // en producción el handler global oculta el mensaje de lo que no es expose
    throw err
  }
}

module.exports = { assertConversation, assertSalesScope }
