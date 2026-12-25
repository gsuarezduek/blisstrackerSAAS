import api from '../api/client'

/**
 * `whatsapp:message` llega a todo el workspace con solo `{ conversationId, messageId }`:
 * los chats son de Ventas y la sala no distingue quién tiene acceso. Quien tiene el
 * chat abierto pide la última página por HTTP (que valida el acceso) y la mezcla
 * con lo que ya muestra. Lo usan WhatsappTab y WhatsappLeadCard.
 */

// Corta a propósito: solo hace falta lo que llegó desde el último render.
const LATEST_LIMIT = 20

// `basePath`: el ámbito de la pantalla (context/WhatsappScopeContext.jsx).
export async function fetchLatestMessages(conversationId, basePath = '/whatsapp') {
  const { data } = await api.get(`${basePath}/conversations/${conversationId}/messages`, { params: { limit: LATEST_LIMIT } })
  return data.messages ?? []
}

// Suma los que faltan, en orden de id. No pisa los que ya están: un `whatsapp:status`
// pudo haberles actualizado la tilde después de que salió el pedido.
export function mergeMessages(prev, incoming) {
  const known = new Set(prev.map(m => m.id))
  const added = incoming.filter(m => !known.has(m.id))
  if (!added.length) return prev
  return [...prev, ...added].sort((a, b) => a.id - b.id)
}

// `whatsapp:messages-removed`: filas que salieron del hilo (hoy, solo reacciones
// reemplazadas o sacadas, ver backend/src/lib/whatsappReactions.js).
export function removeMessages(prev, ids) {
  if (!ids?.length) return prev
  const gone = new Set(ids)
  return prev.some(m => gone.has(m.id)) ? prev.filter(m => !gone.has(m.id)) : prev
}

// Respuesta de POST .../messages/:id/reaction: suma la reacción nueva (si la
// hay) y saca las que reemplazó. El socket avisa lo mismo, pero quien reaccionó
// no espera a que llegue.
export function applyReactionResult(prev, { reaction, removedIds } = {}) {
  return removeMessages(reaction ? mergeMessages(prev, [reaction]) : prev, removedIds)
}

export function postReaction(conversationId, messageId, emoji, basePath = '/whatsapp') {
  return api.post(`${basePath}/conversations/${conversationId}/messages/${messageId}/reaction`, { emoji })
}

/**
 * Los eventos `whatsapp:*` van a todo el workspace y traen `projectId`: el ámbito
 * del número (null = Ventas, ver backend/src/lib/whatsappScope.js). Una pantalla
 * de Ventas descarta los de un proyecto, y al revés.
 */
export function isOtherScope(payload, projectId = null) {
  return (payload?.projectId ?? null) !== (projectId ?? null)
}
