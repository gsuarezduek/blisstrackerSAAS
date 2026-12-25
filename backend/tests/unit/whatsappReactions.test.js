// Reacciones de WhatsApp: reaccionar desde BlissTracker (reactToMessage) y que
// el hilo quede con UNA reacción por lado y por mensaje, igual que WhatsApp —
// tanto cuando reaccionamos nosotros como cuando llega por el webhook (el
// contacto, o nuestro número desde la app nativa).
jest.mock('../../src/lib/prisma', () => ({
  whatsappAccount:      { findUnique: jest.fn(), findMany: jest.fn() },
  whatsappMessage:      { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
  whatsappConversation: { update: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
  contact:              { findFirst: jest.fn() },
  lead:                 { findFirst: jest.fn() },
}))
jest.mock('../../src/lib/whatsappProvider', () => ({
  getProvider: jest.fn(),
  decryptAccount: jest.fn(a => a),
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/lib/whatsappRead', () => ({ markConversationRead: jest.fn(), isConversationUnread: jest.fn(), lastUnreadableMessageIds: jest.fn() }))
jest.mock('../../src/controllers/whatsapp/_shared', () => ({ assertConversation: jest.fn() }))
jest.mock('../../src/controllers/ventas/_shared', () => ({ logLeadEvent: jest.fn() }))
jest.mock('../../src/services/whatsappMedia.service', () => ({ downloadInboundMedia: jest.fn() }))
jest.mock('../../src/services/whatsappBot.service', () => ({ handleInboundForBot: jest.fn() }))
jest.mock('../../src/services/whatsappNotify.service', () => ({ notifyWhatsappConversation: jest.fn() }))
jest.mock('../../src/services/whatsappWebhookHealth.service', () => ({ markWebhookAlive: jest.fn(), markBadSignature: jest.fn() }))
jest.mock('../../src/services/whatsappAttribution.service', () => ({ attributeInboundMessage: jest.fn(), attributionFromConversation: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { getProvider } = require('../../src/lib/whatsappProvider')
const { emitTo } = require('../../src/lib/socket')
const { markConversationRead } = require('../../src/lib/whatsappRead')
const { assertConversation } = require('../../src/controllers/whatsapp/_shared')
const { handleInboundForBot } = require('../../src/services/whatsappBot.service')
const { notifyWhatsappConversation } = require('../../src/services/whatsappNotify.service')
const { reactToMessage } = require('../../src/controllers/whatsapp/conversations.controller')
const { handleChakraWebhook } = require('../../src/webhooks/whatsapp.webhook')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function makeReq(body = {}) {
  return { params: { id: '3', messageId: '20' }, body, workspace: { id: 1 }, user: { userId: 2 } }
}
function makeRes() {
  const res = {}
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}

const sendReaction = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  assertConversation.mockResolvedValue({ id: 3, phoneE164: '+5491100000000', lastInboundAt: new Date(Date.now() - HOUR) })
  prisma.whatsappAccount.findUnique.mockResolvedValue({ id: 1, projectId: null, status: 'active', provider: 'chakra', pluginId: 'p1' })
  sendReaction.mockResolvedValue({ waMessageId: 'wamid.reaction' })
  getProvider.mockReturnValue({ sendReaction })
  // findFirst #1 = el mensaje reaccionado, #2 = nuestra reacción actual sobre él
  prisma.whatsappMessage.findFirst
    .mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.in', reactionEmoji: null, createdAt: new Date(Date.now() - HOUR) })
    .mockResolvedValueOnce(null)
  prisma.whatsappMessage.findMany.mockResolvedValue([])
  prisma.whatsappMessage.create.mockImplementation(({ data }) => Promise.resolve({ id: 60, ...data }))
})

describe('reactToMessage', () => {
  it('manda la reacción, la guarda como mensaje saliente y marca leída la conversación', async () => {
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())

    expect(sendReaction).toHaveBeenCalledWith(expect.objectContaining({ to: '+5491100000000', waMessageId: 'wamid.in', emoji: '👍' }))
    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).toMatchObject({
      direction: 'out', senderType: 'user', senderUserId: 2, reactionEmoji: '👍', reactionToId: 20, content: null, waMessageId: 'wamid.reaction',
    })
    expect(res.status).toHaveBeenCalledWith(201)
    expect(emitTo).toHaveBeenCalledWith('workspace:1', 'whatsapp:message', { conversationId: 3, projectId: null, messageId: 60 })
    expect(markConversationRead).toHaveBeenCalledWith(3, 60)
  })

  it('reemplaza la reacción anterior de nuestro lado: borra la vieja y avisa qué ids salieron', async () => {
    prisma.whatsappMessage.findFirst.mockReset()
      .mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.in', reactionEmoji: null, createdAt: new Date() })
      .mockResolvedValueOnce({ id: 55, reactionEmoji: '❤️' })
    prisma.whatsappMessage.findMany.mockResolvedValue([{ id: 55 }])
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '😂' }), res, jest.fn())

    // Solo las reacciones salientes sobre ese mensaje, sin la recién creada
    expect(prisma.whatsappMessage.findMany.mock.calls[0][0].where).toMatchObject({ reactionToId: 20, direction: 'out', id: { not: 60 } })
    expect(prisma.whatsappMessage.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [55] }, workspaceId: 1 } })
    expect(emitTo).toHaveBeenCalledWith('workspace:1', 'whatsapp:messages-removed', { conversationId: 3, projectId: null, messageIds: [55] })
    expect(res.json.mock.calls[0][0].removedIds).toEqual([55])
  })

  it('emoji vacío saca nuestra reacción: le manda "" a WhatsApp y no crea fila', async () => {
    prisma.whatsappMessage.findFirst.mockReset()
      .mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.in', reactionEmoji: null, createdAt: new Date() })
      .mockResolvedValueOnce({ id: 55, reactionEmoji: '👍' })
    prisma.whatsappMessage.findMany.mockResolvedValue([{ id: 55 }])
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '' }), res, jest.fn())

    expect(sendReaction.mock.calls[0][0].emoji).toBe('')
    expect(prisma.whatsappMessage.create).not.toHaveBeenCalled()
    expect(prisma.whatsappMessage.deleteMany).toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it('sin cambios (sacar algo que no está, o repetir el mismo emoji) no le manda nada a WhatsApp', async () => {
    await reactToMessage(makeReq({ emoji: '' }), makeRes(), jest.fn())
    expect(sendReaction).not.toHaveBeenCalled()

    prisma.whatsappMessage.findFirst.mockReset()
      .mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.in', reactionEmoji: null, createdAt: new Date() })
      .mockResolvedValueOnce({ id: 55, reactionEmoji: '👍' })
    await reactToMessage(makeReq({ emoji: '👍' }), makeRes(), jest.fn())
    expect(sendReaction).not.toHaveBeenCalled()
  })

  it('fuera de la ventana de 24hs devuelve 400 y no manda nada', async () => {
    assertConversation.mockResolvedValue({ id: 3, phoneE164: '+5491100000000', lastInboundAt: new Date(Date.now() - 25 * HOUR) })
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json.mock.calls[0][0].code).toBe('SESSION_WINDOW_EXPIRED')
    expect(sendReaction).not.toHaveBeenCalled()
  })

  it('no deja reaccionar a mensajes de más de 30 días (WhatsApp no los entrega)', async () => {
    prisma.whatsappMessage.findFirst.mockReset()
      .mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.in', reactionEmoji: null, createdAt: new Date(Date.now() - 31 * DAY) })
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json.mock.calls[0][0].code).toBe('REACTION_TOO_OLD')
    expect(sendReaction).not.toHaveBeenCalled()
  })

  it('rechaza texto que no es un emoji, reaccionar a una reacción y mensajes sin id de WhatsApp', async () => {
    let res = makeRes()
    await reactToMessage(makeReq({ emoji: 'hola' }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)

    prisma.whatsappMessage.findFirst.mockReset().mockResolvedValueOnce({ id: 20, waMessageId: 'wamid.r', reactionEmoji: '👍', createdAt: new Date() })
    res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)

    prisma.whatsappMessage.findFirst.mockReset().mockResolvedValueOnce({ id: 20, waMessageId: 'local-123', reactionEmoji: null, createdAt: new Date() })
    res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)

    expect(sendReaction).not.toHaveBeenCalled()
  })

  it('el mensaje tiene que ser de esa conversación', async () => {
    prisma.whatsappMessage.findFirst.mockReset().mockResolvedValueOnce(null)
    const res = makeRes()
    await reactToMessage(makeReq({ emoji: '👍' }), res, jest.fn())

    expect(prisma.whatsappMessage.findFirst.mock.calls[0][0].where).toMatchObject({ id: 20, conversationId: 3, workspaceId: 1 })
    expect(res.status).toHaveBeenCalledWith(404)
  })
})

describe('webhook: reacciones que llegan de WhatsApp', () => {
  let event
  const ACCOUNT = { id: 1, workspaceId: 1, wabaId: 'waba1', webhookSecret: null }

  function webhookReq() {
    return { body: Buffer.from('{}'), headers: {} }
  }

  beforeEach(() => {
    prisma.whatsappMessage.findFirst.mockReset()
    getProvider.mockReturnValue({ parseInboundEvent: () => event, verifyWebhookSignature: jest.fn() })
    // El webhook resuelve la cuenta por phone_number_id / WABA (resolveWebhookAccounts).
    prisma.whatsappAccount.findMany.mockResolvedValue([ACCOUNT])
    prisma.whatsappMessage.findUnique.mockResolvedValue(null)
    prisma.contact.findFirst.mockResolvedValue(null)
    prisma.whatsappConversation.findUnique.mockResolvedValue({ id: 3 })
    prisma.whatsappConversation.upsert.mockResolvedValue({ id: 3, isBlocked: false, phoneE164: '+5491100000000' })
    prisma.lead.findFirst.mockResolvedValue(null)
  })

  it('el contacto saca su reacción: se borra la que tenía, sin fila nueva ni aviso', async () => {
    event = { kind: 'message', wabaId: 'waba1', type: 'reaction', waMessageId: 'wamid.x', from: '5491100000000', reactionEmoji: '', reactionToWaMessageId: 'wamid.out' }
    prisma.whatsappMessage.findFirst.mockResolvedValue({ id: 20, conversationId: 3 })
    prisma.whatsappMessage.findMany.mockResolvedValue([{ id: 41 }])

    await handleChakraWebhook(webhookReq(), makeRes())

    expect(prisma.whatsappMessage.findMany.mock.calls[0][0].where).toMatchObject({ reactionToId: 20, direction: 'in' })
    expect(prisma.whatsappMessage.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [41] }, workspaceId: 1 } })
    expect(emitTo).toHaveBeenCalledWith('workspace:1', 'whatsapp:messages-removed', { conversationId: 3, projectId: null, messageIds: [41] })
    expect(prisma.whatsappMessage.create).not.toHaveBeenCalled()
    expect(notifyWhatsappConversation).not.toHaveBeenCalled()
  })

  it('una reacción nueva del contacto reemplaza la anterior y no dispara al bot', async () => {
    event = { kind: 'message', wabaId: 'waba1', type: 'reaction', waMessageId: 'wamid.y', from: '5491100000000', reactionEmoji: '❤️', reactionToWaMessageId: 'wamid.out' }
    prisma.whatsappMessage.findFirst.mockResolvedValue({ id: 20 })
    prisma.whatsappMessage.findMany.mockResolvedValue([{ id: 41 }])

    await handleChakraWebhook(webhookReq(), makeRes())

    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).toMatchObject({ direction: 'in', reactionEmoji: '❤️', reactionToId: 20 })
    expect(prisma.whatsappMessage.findMany.mock.calls[0][0].where).toMatchObject({ reactionToId: 20, direction: 'in', id: { not: 60 } })
    expect(prisma.whatsappMessage.deleteMany).toHaveBeenCalled()
    expect(handleInboundForBot).not.toHaveBeenCalled()
  })

  it('una reacción desde la app del número reemplaza la que pusimos desde BlissTracker', async () => {
    event = { kind: 'message_echo', wabaId: 'waba1', type: 'reaction', waMessageId: 'wamid.z', to: '5491100000000', reactionEmoji: '🙏', reactionToWaMessageId: 'wamid.in' }
    prisma.whatsappMessage.findFirst.mockResolvedValue({ id: 20 })
    prisma.whatsappMessage.findMany.mockResolvedValue([{ id: 59 }])

    await handleChakraWebhook(webhookReq(), makeRes())

    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).toMatchObject({ direction: 'out', senderType: 'app_echo', reactionEmoji: '🙏' })
    expect(prisma.whatsappMessage.findMany.mock.calls[0][0].where).toMatchObject({ reactionToId: 20, direction: 'out' })
    expect(prisma.whatsappMessage.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [59] }, workspaceId: 1 } })
  })
})
