/**
 * Auditoría 7.4 — el último mensaje de cada canal vive en el canal
 * (`lastMessageId` / `lastMessageAt`) y se mueve en la misma transacción del envío.
 */
jest.mock('../../src/lib/prisma', () => {
  const p = {
    chatMessage: { create: jest.fn(), findFirst: jest.fn() },
    chatChannel: { updateMany: jest.fn() },
  }
  p.$transaction = jest.fn(fn => fn(p))
  return p
})

const prisma = require('../../src/lib/prisma')
const { createChannelMessage, refreshLastMessageAfterDelete } = require('../../src/lib/chatLastMessage')

beforeEach(() => jest.clearAllMocks())

describe('createChannelMessage', () => {
  it('crea el mensaje y mueve el puntero en la misma transacción, solo hacia adelante', async () => {
    const createdAt = new Date('2026-12-21T12:00:00Z')
    prisma.chatMessage.create.mockResolvedValue({ id: 50, channelId: 7, createdAt })
    prisma.chatChannel.updateMany.mockResolvedValue({ count: 1 })

    const msg = await createChannelMessage({ data: { channelId: 7, content: 'hola' }, include: { author: true } })

    expect(msg.id).toBe(50)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.chatMessage.create).toHaveBeenCalledWith({ data: { channelId: 7, content: 'hola' }, include: { author: true } })
    // Si otro envío más nuevo ya movió el puntero, este no lo pisa.
    expect(prisma.chatChannel.updateMany).toHaveBeenCalledWith({
      where: { id: 7, OR: [{ lastMessageId: null }, { lastMessageId: { lt: 50 } }] },
      data: { lastMessageId: 50, lastMessageAt: createdAt },
    })
  })
})

describe('refreshLastMessageAfterDelete', () => {
  it('si se borró el último, el puntero pasa al anterior', async () => {
    const createdAt = new Date('2026-12-20T09:00:00Z')
    prisma.chatMessage.findFirst.mockResolvedValue({ id: 49, createdAt })

    await refreshLastMessageAfterDelete(7, 50)

    expect(prisma.chatChannel.updateMany).toHaveBeenCalledWith({
      where: { id: 7, lastMessageId: 50 },
      data: { lastMessageId: 49, lastMessageAt: createdAt },
    })
  })

  it('canal vacío: el puntero queda en null', async () => {
    prisma.chatMessage.findFirst.mockResolvedValue(null)
    await refreshLastMessageAfterDelete(7, 50)
    expect(prisma.chatChannel.updateMany).toHaveBeenCalledWith({
      where: { id: 7, lastMessageId: 50 },
      data: { lastMessageId: null, lastMessageAt: null },
    })
  })
})
