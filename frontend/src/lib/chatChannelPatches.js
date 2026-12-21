// Cambios a la lista de canales del chat a partir de lo que trae el evento del
// socket, sin volver a pedir `GET /chat/channels` (auditoría 7.3). Antes cada
// mensaje recargaba la lista en todas las pestañas abiertas del workspace, varias
// veces por pestaña.
//
// Cada función devuelve la lista nueva, o `null` cuando el evento no alcanza para
// decidir (un canal que esta pestaña todavía no conoce, o un backend viejo que no
// manda `messageId`). Con `null`, quien llama programa una recarga.

function patch(channels, channelId, fn) {
  const i = channels.findIndex(c => c.id === channelId)
  if (i === -1) return null
  const next = channels.slice()
  next[i] = fn(channels[i])
  return next
}

// `chat:unread` — llega a todo el workspace por cada mensaje nuevo, con ids y hora.
// Un mensaje que la lista ya incluye (por ejemplo, porque una recarga lo trajo
// antes que el evento) no se vuelve a contar.
export function applyUnread(channels, { channelId, authorId, messageId, createdAt } = {}, myUserId) {
  if (!messageId) return null
  return patch(channels, channelId, c => {
    if (c.lastMessage?.id && messageId <= c.lastMessage.id) return c
    const lastMessage = { ...(c.lastMessage || {}), id: messageId, createdAt }
    // El propio mensaje ya cuenta como leído (lo marca el backend al enviarlo).
    if (authorId && authorId === myUserId) return { ...c, lastMessage, lastReadAt: createdAt }
    return { ...c, lastMessage, unreadCount: (c.unreadCount || 0) + 1 }
  })
}

// `chat:read` — solo llega a las pestañas de quien leyó; abrir el canal también
// limpia sus menciones.
export function applyRead(channels, { channelId, lastReadAt } = {}) {
  return patch(channels, channelId, c => ({ ...c, unreadCount: 0, mentionCount: 0, lastReadAt: lastReadAt || c.lastReadAt }))
}

// `notification:new` de tipo CHAT_MENTION — llega solo a la persona mencionada.
export function applyMention(channels, { channelId } = {}) {
  return patch(channels, channelId, c => ({ ...c, mentionCount: (c.mentionCount || 0) + 1 }))
}
