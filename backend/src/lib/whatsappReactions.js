const prisma = require('./prisma')
const { emitTo } = require('./socket')

// Reacciones de WhatsApp: cada lado de la conversación tiene UNA sola reacción
// por mensaje, igual que en WhatsApp. "Nuestro lado" es el número del negocio,
// así que lo comparten el equipo desde BlissTracker y quien reaccione desde la
// app o WhatsApp Web del número (eco, senderType 'app_echo'): todas son
// `direction: 'out'`. El contacto es `direction: 'in'`.
//
// Una reacción se guarda como un WhatsappMessage más (reactionEmoji +
// reactionToId). Poner otra reemplaza a la anterior del mismo lado y sacarla
// (emoji vacío) la borra: se borran las filas viejas en vez de acumularlas, así
// el hilo muestra lo que se ve en WhatsApp y no un historial de cambios.
// `lastReadMessageId` no es FK, así que borrar una fila que fue "lo último
// visto" no rompe el leído (el puntero solo se compara por id).

/**
 * Borra las reacciones de `direction` sobre el mensaje `targetId`, salvo
 * `keepId` (la que se acaba de guardar). Avisa por socket qué ids salieron del
 * hilo — solo ids, mismo criterio que `whatsapp:message`. `projectId` es el ámbito
 * de la conversación (lib/whatsappScope.js), para que cada pantalla descarte lo ajeno.
 */
async function clearReactions({ workspaceId, projectId = null, conversationId, targetId, direction, keepId = null }) {
  const stale = await prisma.whatsappMessage.findMany({
    where: {
      workspaceId, reactionToId: targetId, direction, reactionEmoji: { not: null },
      ...(keepId ? { id: { not: keepId } } : {}),
    },
    select: { id: true },
  })
  if (stale.length === 0) return []
  const ids = stale.map(m => m.id)
  await prisma.whatsappMessage.deleteMany({ where: { id: { in: ids }, workspaceId } })
  emitTo(`workspace:${workspaceId}`, 'whatsapp:messages-removed', { conversationId, projectId, messageIds: ids })
  return ids
}

module.exports = { clearReactions }
