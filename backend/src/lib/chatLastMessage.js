const prisma = require('./prisma')

// Último mensaje de cada canal guardado en el canal (`ChatChannel.lastMessageId` /
// `lastMessageAt`, auditoría 7.4). `GET /chat/channels` lo necesita para cada canal
// —orden "Últimos" y para saber si hay no leídos— y antes lo sacaba con un include
// `messages: { take: 1 }`, que Prisma resuelve trayendo todos los mensajes de todos
// los canales y cortando en memoria.
//
// Todo mensaje nuevo pasa por `createChannelMessage`, que crea el mensaje y mueve el
// puntero en la misma transacción. El puntero solo avanza: si dos envíos se cruzan,
// el que termina último no pisa uno más nuevo.

async function createChannelMessage({ data, include }) {
  return prisma.$transaction(async (tx) => {
    const message = await tx.chatMessage.create({ data, include })
    await tx.chatChannel.updateMany({
      where: { id: message.channelId, OR: [{ lastMessageId: null }, { lastMessageId: { lt: message.id } }] },
      data: { lastMessageId: message.id, lastMessageAt: message.createdAt },
    })
    return message
  })
}

// Después de borrar un mensaje: si era el último, el puntero pasa al anterior (o a
// null si el canal quedó vacío).
async function refreshLastMessageAfterDelete(channelId, deletedId) {
  const prev = await prisma.chatMessage.findFirst({
    where: { channelId }, orderBy: { id: 'desc' }, select: { id: true, createdAt: true },
  })
  await prisma.chatChannel.updateMany({
    where: { id: channelId, lastMessageId: deletedId },
    data: { lastMessageId: prev?.id ?? null, lastMessageAt: prev?.createdAt ?? null },
  })
}

module.exports = { createChannelMessage, refreshLastMessageAfterDelete }
