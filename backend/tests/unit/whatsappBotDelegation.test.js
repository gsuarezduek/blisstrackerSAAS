// "Devolver al bot" (toggleConversationBot) con indicación y "responder ahora",
// y el retiro del bot cuando responde una persona desde la app (sendMessage),
// controllers/whatsapp/conversations.controller.js.
jest.mock('../../src/lib/prisma', () => ({
  whatsappAccount:      { findUnique: jest.fn() },
  whatsappBotConfig:    { findFirst: jest.fn() },
  whatsappMessage:      { create: jest.fn(), findFirst: jest.fn() },
  whatsappConversation: { update: jest.fn(), updateMany: jest.fn() },
  contact:              { findFirst: jest.fn() },
  lead:                 { findFirst: jest.fn() },
  mcpToken:             { findFirst: jest.fn() },
}))
jest.mock('../../src/lib/whatsappProvider', () => ({ getProvider: jest.fn(), decryptAccount: jest.fn(a => a) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/lib/whatsappRead', () => ({ markConversationRead: jest.fn(), isConversationUnread: jest.fn(), lastUnreadableMessageIds: jest.fn() }))
jest.mock('../../src/controllers/whatsapp/_shared', () => ({ ...jest.requireActual('../../src/controllers/whatsapp/_shared'), assertConversation: jest.fn() }))
jest.mock('../../src/controllers/ventas/_shared', () => ({ logLeadEvent: jest.fn() }))
jest.mock('../../src/services/whatsappBot.service', () => ({ maybeRespondWithBot: jest.fn().mockResolvedValue() }))

const prisma = require('../../src/lib/prisma')
const { getProvider } = require('../../src/lib/whatsappProvider')
const { emitTo } = require('../../src/lib/socket')
const { assertConversation } = require('../../src/controllers/whatsapp/_shared')
const { maybeRespondWithBot } = require('../../src/services/whatsappBot.service')
const { sendMessage, toggleConversationBot } = require('../../src/controllers/whatsapp/conversations.controller')

const HOUR = 60 * 60 * 1000
const makeReq = (body = {}) => ({ params: { id: '3' }, body, workspace: { id: 1 }, user: { userId: 2 } })
function makeRes() {
  const res = {}
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}
const flush = () => new Promise(resolve => setImmediate(resolve))

beforeEach(() => {
  jest.clearAllMocks()
  assertConversation.mockResolvedValue({ id: 3, phoneE164: '+5491100000000', contactId: null, lastInboundAt: new Date(Date.now() - HOUR) })
  prisma.whatsappConversation.update.mockImplementation(({ data }) => Promise.resolve({
    id: 3, contactId: null, isBlocked: false, lastInboundAt: new Date(Date.now() - HOUR), agentControl: null, ...data,
  }))
  // La cuenta de la conversación (lib/whatsappScope.js sendingAccountFor).
  prisma.whatsappAccount.findUnique.mockResolvedValue({ id: 1, workspaceId: 1, projectId: null, status: 'active', provider: 'chakra', pluginId: 'p1' })
  prisma.whatsappBotConfig.findFirst.mockResolvedValue({ enabled: true, stopOnHumanReply: false })
  prisma.whatsappMessage.findFirst.mockResolvedValue({ direction: 'in' })
})

describe('devolver al bot', () => {
  it('guarda la indicación (recortada) y la fecha de la delegación', async () => {
    const res = makeRes()
    await toggleConversationBot(makeReq({ botEnabled: true, botNote: `  Ofrecele turno el martes ${'x'.repeat(600)}` }), res, jest.fn())
    const { data } = prisma.whatsappConversation.update.mock.calls[0][0]
    expect(data.botNote.startsWith('Ofrecele turno el martes')).toBe(true)
    expect(data.botNote).toHaveLength(500)
    expect(data.botDelegatedAt).toBeInstanceOf(Date)
    expect(data.botStoppedReason).toBeNull()
    expect(res.json.mock.calls[0][0]).toMatchObject({ botEnabled: true, replying: false })
  })

  it('"responder ahora" con el último mensaje del contacto y la ventana abierta: el bot responde', async () => {
    const res = makeRes()
    await toggleConversationBot(makeReq({ botEnabled: true, replyNow: true }), res, jest.fn())
    expect(res.json.mock.calls[0][0].replying).toBe(true)
    await flush()
    expect(maybeRespondWithBot).toHaveBeenCalledTimes(1)
    expect(maybeRespondWithBot.mock.calls[0][0].conversation).toMatchObject({ id: 3, botEnabled: true })
  })

  it.each([
    ['el último mensaje ya es nuestro', () => prisma.whatsappMessage.findFirst.mockResolvedValue({ direction: 'out' })],
    ['el bot del workspace está apagado', () => prisma.whatsappBotConfig.findFirst.mockResolvedValue({ enabled: false })],
    ['la ventana de 24 h venció', () => prisma.whatsappConversation.update.mockImplementation(({ data }) => Promise.resolve({ id: 3, isBlocked: false, lastInboundAt: new Date(Date.now() - 25 * HOUR), ...data }))],
  ])('"responder ahora" no responde si %s', async (_, setup) => {
    setup()
    const res = makeRes()
    await toggleConversationBot(makeReq({ botEnabled: true, replyNow: true }), res, jest.fn())
    await flush()
    expect(res.json.mock.calls[0][0].replying).toBe(false)
    expect(maybeRespondWithBot).not.toHaveBeenCalled()
  })

  it('tomar el control borra la indicación y deja el motivo', async () => {
    await toggleConversationBot(makeReq({ botEnabled: false, botNote: 'no aplica' }), makeRes(), jest.fn())
    expect(prisma.whatsappConversation.update.mock.calls[0][0].data).toMatchObject({ botEnabled: false, botNote: null, botStoppedReason: 'manual' })
  })
})

describe('una persona responde desde la app', () => {
  beforeEach(() => {
    getProvider.mockReturnValue({ sendSessionMessage: jest.fn().mockResolvedValue({ waMessageId: 'wamid.1' }) })
    prisma.whatsappMessage.create.mockImplementation(({ data }) => Promise.resolve({ id: 50, ...data }))
  })

  it('con la regla prendida, el bot se retira de la conversación', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue({ stopOnHumanReply: true })
    prisma.whatsappConversation.updateMany.mockResolvedValue({ count: 1 })
    await sendMessage(makeReq({ content: 'Hola, te escribo yo' }), makeRes(), jest.fn())
    expect(prisma.whatsappConversation.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 3, botEnabled: true }, data: { botEnabled: false, botStoppedReason: 'human_reply' },
    })
    expect(emitTo).toHaveBeenCalledWith('workspace:1', 'whatsapp:bot', expect.objectContaining({ botStoppedReason: 'human_reply' }))
  })

  it('con la regla apagada, el bot sigue a cargo', async () => {
    await sendMessage(makeReq({ content: 'Hola' }), makeRes(), jest.fn())
    expect(prisma.whatsappConversation.updateMany).not.toHaveBeenCalled()
  })
})
