// Reacciones de WhatsApp en el hilo: el backend las guarda como un mensaje más
// (`reactionEmoji` + `reactionTo`), pero se muestran como en WhatsApp, pegadas
// al mensaje reaccionado. Cada lado tiene una sola: la del contacto
// (`direction: 'in'`) y la del número del negocio (`'out'`, la comparte el
// equipo con la app nativa del número). Ver backend/src/lib/whatsappReactions.js.

// Meta no entrega una reacción a un mensaje de más de 30 días.
export const REACTION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

// Atajos del selector, los mismos seis de WhatsApp.
export const WHATSAPP_QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

/**
 * Para cada mensaje cargado: su reacción de cada lado (la más nueva, por si
 * todavía no llegó el aviso de que se borró la anterior). Las reacciones cuyo
 * mensaje no está cargado (página más vieja, o fuera de nuestro historial)
 * quedan como burbuja suelta: si no, se perderían de vista.
 */
export function groupReactions(messages) {
  const loaded = new Set(messages.map(m => m.id))
  const byTarget = new Map()
  const attached = new Set()
  for (const m of messages) {
    const targetId = m.reactionEmoji ? (m.reactionTo?.id ?? m.reactionToId) : null
    if (!targetId || !loaded.has(targetId)) continue
    attached.add(m.id)
    const side = m.direction === 'out' ? 'out' : 'in'
    const slot = byTarget.get(targetId) || {}
    if (!slot[side] || slot[side].id < m.id) slot[side] = m
    byTarget.set(targetId, slot)
  }
  return { byTarget, attached }
}

// ¿Se le puede poner una reacción a este mensaje? (la ventana de 24 hs la
// decide quien llama.)
export function canReactTo(message, now = Date.now()) {
  if (!message || message.reactionEmoji) return false
  if (!message.waMessageId || message.waMessageId.startsWith('local-')) return false
  return now - new Date(message.createdAt).getTime() <= REACTION_MAX_AGE_MS
}

// Quién puso la reacción, para el tooltip.
export function reactionAuthor(reaction) {
  if (reaction.direction !== 'out') return 'El contacto'
  if (reaction.senderType === 'app_echo') return 'Desde la app de WhatsApp'
  return reaction.senderUser?.name || 'Tu equipo'
}
