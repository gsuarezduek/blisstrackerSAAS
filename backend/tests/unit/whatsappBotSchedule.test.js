// Motor del bot de WhatsApp con las reglas de la Fase 2 (services/whatsappBot.service.js):
// fuera de horario agenda la respuesta y manda el aviso de ausencia como mucho
// cada 12 h; el cron reagenda si venció fuera de horario; el tope mensual frena
// la respuesta y avisa; la indicación del equipo llega al prompt; y lo que
// cuenta como "ya respondió una persona".
jest.mock('../../src/lib/prisma', () => ({
  workspace:            { findUnique: jest.fn() },
  whatsappBotConfig:    { findFirst: jest.fn(), updateMany: jest.fn() },
  whatsappConversation: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  whatsappMessage:      { create: jest.fn(), count: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
  notification:         { createMany: jest.fn() },
  mcpToken:             { count: jest.fn() },
  service:              { findMany: jest.fn().mockResolvedValue([]) },
  lead:                 { findFirst: jest.fn() },
  company:              { findUnique: jest.fn() },
}))
jest.mock('../../src/lib/claude', () => ({ createMessage: jest.fn() }))
jest.mock('../../src/lib/whatsappProvider', () => ({ getProvider: jest.fn(), decryptAccount: jest.fn(a => a) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/controllers/ventas/_shared', () => ({ logLeadEvent: jest.fn() }))
jest.mock('../../src/services/whatsappBotDocument.service', () => ({ buildKnowledgeBlock: jest.fn().mockResolvedValue('') }))
jest.mock('../../src/services/whatsappNotify.service', () => ({ notifyWhatsappConversation: jest.fn(), salesRecipientIds: jest.fn().mockResolvedValue([2]) }))
jest.mock('../../src/services/whatsappBotUsage.service', () => ({ monthlyUsage: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { createMessage } = require('../../src/lib/claude')
const { getProvider } = require('../../src/lib/whatsappProvider')
const { monthlyUsage } = require('../../src/services/whatsappBotUsage.service')
const bot = require('../../src/services/whatsappBot.service')

const TZ = 'America/Argentina/Buenos_Aires'
const account = { id: 1, workspaceId: 9, provider: 'chakra' }
const conversation = { id: 3 }
const WEEKDAYS = [1, 2, 3, 4, 5].map(day => ({ day, from: '09:00', to: '18:00' }))
// Lunes 21/12/2026 a las 21:00 en Argentina (cerrado); abre el martes a las 9.
const CLOSED_NOW = new Date('2026-12-22T00:00:00Z')
const TUESDAY_9 = new Date('2026-12-22T12:00:00Z')
const sendSessionMessage = jest.fn()

const config = (over = {}) => ({
  id: 1, enabled: true, scheduleMode: 'hours', schedule: WEEKDAYS, outOfHoursMessage: 'Volvemos mañana a las 9',
  agentWaitMins: 0, blockedWords: [], escalationWords: [], examples: [], model: 'haiku-5-5', ...over,
})
const reply = JSON.stringify({ reply: 'Hola, ¿en qué te ayudo?', escalate: false, escalateReason: null, insights: { industry: null, website: null, contactEmail: null, summary: null } })

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers({ now: CLOSED_NOW.getTime(), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  prisma.workspace.findUnique.mockResolvedValue({ timezone: TZ })
  getProvider.mockReturnValue({ sendSessionMessage })
  sendSessionMessage.mockResolvedValue({ waMessageId: 'wamid.bot' })
  prisma.whatsappMessage.create.mockImplementation(({ data }) => Promise.resolve({ id: 70, ...data }))
  prisma.whatsappConversation.updateMany.mockResolvedValue({ count: 1 })
  prisma.whatsappConversation.update.mockResolvedValue({})
  prisma.whatsappMessage.count.mockResolvedValue(0)
  createMessage.mockResolvedValue({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: reply }], usage: { input_tokens: 10, output_tokens: 5 } })
})

afterEach(() => jest.useRealTimers())

describe('mensaje entrante fuera de horario', () => {
  beforeEach(() => {
    prisma.whatsappConversation.findUnique.mockResolvedValue({ botEnabled: true, isBlocked: false, phoneE164: '+5491100000000', outOfHoursNotifiedAt: null, botDelegatedAt: null })
  })

  it('agenda la respuesta para la próxima apertura y manda el aviso de ausencia', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config())
    await bot.handleInboundForBot({ account, conversation, contact: null })

    expect(prisma.whatsappConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 3, botEnabled: true, isBlocked: false }, data: { botReplyDueAt: TUESDAY_9 },
    })
    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Volvemos mañana a las 9' }))
    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).toMatchObject({ senderType: 'bot', direction: 'out' })
    // No generó una respuesta con IA.
    expect(createMessage).not.toHaveBeenCalled()
  })

  it('el aviso no se repite si otro mensaje ya lo reclamó (12 h)', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config())
    prisma.whatsappConversation.updateMany
      .mockResolvedValueOnce({ count: 1 }) // agenda
      .mockResolvedValueOnce({ count: 0 }) // el aviso ya lo mandó otro mensaje
    await bot.handleInboundForBot({ account, conversation, contact: null })
    expect(sendSessionMessage).not.toHaveBeenCalled()
  })

  it('sin aviso cargado, solo agenda', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config({ outOfHoursMessage: null }))
    await bot.handleInboundForBot({ account, conversation, contact: null })
    expect(prisma.whatsappConversation.updateMany).toHaveBeenCalledTimes(1)
    expect(sendSessionMessage).not.toHaveBeenCalled()
  })

  it('si el bot ya no la atiende, ni agenda ni avisa', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config())
    prisma.whatsappConversation.findUnique.mockResolvedValue({ botEnabled: false, isBlocked: false })
    await bot.handleInboundForBot({ account, conversation, contact: null })
    expect(prisma.whatsappConversation.updateMany).not.toHaveBeenCalled()
    expect(sendSessionMessage).not.toHaveBeenCalled()
  })

  it('en horario responde como siempre', async () => {
    jest.setSystemTime(Date.parse('2026-12-22T13:00:00Z')) // martes 10:00
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config())
    prisma.whatsappConversation.findUnique.mockResolvedValue({ botEnabled: false })
    await bot.handleInboundForBot({ account, conversation, contact: null })
    // Pasó a maybeRespondWithBot, que vuelve a leer la config.
    expect(prisma.whatsappBotConfig.findFirst).toHaveBeenCalledTimes(2)
    expect(sendSessionMessage).not.toHaveBeenCalled()
  })
})

describe('runDueBotReplies con horario', () => {
  it('una espera que vence fuera de horario se reagenda para la apertura', async () => {
    const dueAt = new Date(+CLOSED_NOW - 60 * 1000)
    prisma.whatsappConversation.findMany.mockResolvedValue([{ id: 3, botReplyDueAt: dueAt }])
    prisma.whatsappConversation.findUnique.mockResolvedValue({ id: 3, botEnabled: true, isBlocked: false, account, contact: null, lastInboundAt: dueAt })
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config())

    const result = await bot.runDueBotReplies(CLOSED_NOW)

    expect(prisma.whatsappConversation.updateMany).toHaveBeenLastCalledWith({ where: { id: 3, botReplyDueAt: null }, data: { botReplyDueAt: TUESDAY_9 } })
    expect(prisma.whatsappMessage.findFirst).not.toHaveBeenCalled()
    expect(result.responded).toBe(0)
  })
})

describe('maybeRespondWithBot', () => {
  const fresh = (over = {}) => ({ botEnabled: true, isBlocked: false, phoneE164: '+5491100000000', botDelegatedAt: null, botNote: null, botReplyDueAt: null, ...over })

  beforeEach(() => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ direction: 'in', content: '¿Tienen turnos?', senderType: 'contact', reactionEmoji: null }])
  })

  it('con el tope alcanzado no llama a la IA y avisa una vez', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config({ scheduleMode: 'always', monthlyCostCapUsd: '5.00' }))
    prisma.whatsappConversation.findUnique.mockResolvedValue(fresh())
    monthlyUsage.mockResolvedValue({ cost: { total: 5.2 } })
    prisma.whatsappBotConfig.updateMany.mockResolvedValue({ count: 1 })

    await bot.maybeRespondWithBot({ account, conversation, contact: null })

    expect(createMessage).not.toHaveBeenCalled()
    expect(sendSessionMessage).not.toHaveBeenCalled()
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({ userId: 2, type: 'WHATSAPP_BOT_CAP' })
  })

  it('debajo del tope responde, con la indicación del equipo en el prompt (sin caché)', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config({ scheduleMode: 'always', monthlyCostCapUsd: '5.00' }))
    prisma.whatsappConversation.findUnique.mockResolvedValue(fresh({ botNote: 'Ofrecele turno el martes' }))
    monthlyUsage.mockResolvedValue({ cost: { total: 1 } })

    await bot.maybeRespondWithBot({ account, conversation, contact: null })

    const { system } = createMessage.mock.calls[0][0]
    expect(system).toHaveLength(2)
    expect(system[1].cache_control).toBeUndefined()
    expect(system[1].text).toContain('Ofrecele turno el martes')
    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hola, ¿en qué te ayudo?' }))
  })

  it('cancela la respuesta agendada que esta respuesta ya cubre (solo si no cambió)', async () => {
    const dueAt = new Date('2026-12-22T12:00:00Z')
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(config({ scheduleMode: 'always' }))
    prisma.whatsappConversation.findUnique.mockResolvedValue(fresh({ botReplyDueAt: dueAt }))

    await bot.maybeRespondWithBot({ account, conversation, contact: null })

    expect(prisma.whatsappConversation.updateMany).toHaveBeenCalledWith({ where: { id: 3, botReplyDueAt: dueAt }, data: { botReplyDueAt: null } })
  })
})

describe('humanAlreadyReplied', () => {
  it('cuenta lo mandado desde la app, desde el celular y desde el portal del cliente, sin reacciones', async () => {
    await bot.humanAlreadyReplied(3)
    expect(prisma.whatsappMessage.count.mock.calls[0][0].where).toEqual({ conversationId: 3, senderType: { in: ['user', 'app_echo', 'client'] }, reactionEmoji: null })
  })

  it('después de devolvérsela al bot, solo cuenta lo posterior', async () => {
    const since = new Date('2026-12-20T15:00:00Z')
    prisma.whatsappMessage.count.mockResolvedValue(0)
    expect(await bot.humanAlreadyReplied(3, since)).toBe(false)
    expect(prisma.whatsappMessage.count.mock.calls[0][0].where.createdAt).toEqual({ gt: since })
  })
})
