// Costos del bot de WhatsApp: lo que cobra Meta por los mensajes (estimado,
// services/whatsappMetaCost.service.js), el consumo de IA del mes
// (services/whatsappBotUsage.service.js) y el costo que guarda cada llamada
// (lib/logTokens.js).
jest.mock('../../src/lib/prisma', () => ({
  aiTokenLog: { create: jest.fn(), groupBy: jest.fn(), aggregate: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const { estimateFromMessages, FREE_SERVICE_MESSAGES_PER_MONTH } = require('../../src/services/whatsappMetaCost.service')
const { monthlyUsage, replyProfile } = require('../../src/services/whatsappBotUsage.service')
const { logTokens } = require('../../src/lib/logTokens')

const RATES = { SERVICE: 0.01, MARKETING: 0.06, UTILITY: 0.02, AUTHENTICATION: 0.03 }
const T0 = new Date('2026-12-01T12:00:00Z')
const msg = (over = {}) => ({
  status: 'delivered', viaTemplate: false, templateCategory: null, senderType: 'bot',
  createdAt: T0, conversation: { accountId: 1, attributionSource: null, attributedAt: null }, ...over,
})
const many = (n, over) => Array.from({ length: n }, (_, i) => msg({ createdAt: new Date(+T0 + i * 1000), ...over }))

describe('estimateFromMessages (Meta)', () => {
  it('los primeros 1.000 mensajes de servicio del mes son gratis, por número', () => {
    const { accounts, totalUsd } = estimateFromMessages([
      ...many(FREE_SERVICE_MESSAGES_PER_MONTH + 50),
      ...many(10, { conversation: { accountId: 2 } }),
    ], RATES)
    const a1 = accounts.find(a => a.accountId === 1)
    const a2 = accounts.find(a => a.accountId === 2)
    expect(a1.service).toMatchObject({ delivered: 1050, freeTier: 1000, billable: 50, costUsd: 0.5 })
    expect(a2.service).toMatchObject({ freeTier: 10, billable: 0, costUsd: 0 })
    expect(totalUsd).toBe(0.5)
  })

  it('plantillas: cada categoría a su tarifa; sin categoría se cotiza como marketing', () => {
    const { accounts } = estimateFromMessages([
      msg({ viaTemplate: true, templateCategory: 'UTILITY' }),
      msg({ viaTemplate: true, templateCategory: 'authentication' }),
      msg({ viaTemplate: true, templateCategory: null }),
    ], RATES)
    const a = accounts[0]
    expect(a.templates.UTILITY.costUsd).toBe(0.02)
    expect(a.templates.AUTHENTICATION.costUsd).toBe(0.03)
    expect(a.templates.MARKETING.costUsd).toBe(0.06)
    expect(a.templatesWithoutCategory).toBe(1)
    expect(a.totalUsd).toBe(0.11)
    // Las plantillas no gastan los 1.000 gratis.
    expect(a.service.freeTier).toBe(0)
  })

  it('no cuenta lo que no se entregó ni los ecos del celular', () => {
    const { accounts } = estimateFromMessages([
      msg({ status: 'sent' }), msg({ status: 'failed' }),
      msg({ senderType: 'app_echo' }), msg({ status: 'read' }),
    ], RATES)
    expect(accounts[0].service.delivered).toBe(1)
  })

  it('lo mandado en la ventana de un anuncio click-to-WhatsApp es gratis y no gasta el cupo', () => {
    const ad = { accountId: 1, attributionSource: 'meta_referral', attributedAt: T0 }
    const { accounts } = estimateFromMessages([
      msg({ conversation: ad, createdAt: new Date(+T0 + 60 * 60 * 1000) }),
      msg({ conversation: ad, viaTemplate: true, templateCategory: 'MARKETING', createdAt: new Date(+T0 + 2 * 60 * 60 * 1000) }),
      msg({ conversation: ad, createdAt: new Date(+T0 + 80 * 60 * 60 * 1000) }), // pasadas las 72 h
    ], RATES)
    const a = accounts[0]
    expect(a.service).toMatchObject({ freeWindow: 1, freeTier: 1 })
    expect(a.templates.MARKETING).toMatchObject({ freeWindow: 1, billable: 0, costUsd: 0 })
  })

  it('sin tarifas cargadas: volumen sin costo', () => {
    const { totalUsd, accounts } = estimateFromMessages(many(1200), { SERVICE: 0, MARKETING: 0, UTILITY: 0, AUTHENTICATION: 0 })
    expect(totalUsd).toBe(0)
    expect(accounts[0].service.billable).toBe(200)
  })
})

describe('monthlyUsage (IA del bot)', () => {
  it('suma el costo guardado y cotiza como Haiku 4.5 las filas viejas sin modelo', async () => {
    prisma.aiTokenLog.groupBy.mockResolvedValue([
      { service: 'whatsapp_bot', model: 'claude-haiku-5-5', _sum: { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: '0.100000' }, _count: { _all: 10 } },
      { service: 'whatsapp_bot', model: null, _sum: { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: null }, _count: { _all: 5 } },
      { service: 'whatsapp_bot_test', model: 'claude-haiku-5-5', _sum: { inputTokens: 0, outputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: '0.500000' }, _count: { _all: 2 } },
    ])
    const usage = await monthlyUsage(9, '2026-12')

    const where = prisma.aiTokenLog.groupBy.mock.calls[0][0].where
    expect(where).toMatchObject({ workspaceId: 9, projectId: null, service: { in: ['whatsapp_bot', 'whatsapp_bot_test', 'whatsapp_bot_document'] } })
    expect(usage.cost.total).toBeCloseTo(0.1 + 1 + 0.5)
    expect(usage.cost.input).toBeCloseTo(1.1)
    expect(usage.cost.output).toBeCloseTo(0.5)
    expect(usage.byService.whatsapp_bot).toMatchObject({ calls: 15 })
    expect(usage.byService.whatsapp_bot.costUsd).toBeCloseTo(1.1)
    expect(usage.tokens.inputTokens).toBe(2_000_000)
  })
})

describe('replyProfile', () => {
  it('usa las respuestas reales; si no hay, las pruebas; si no, un perfil típico', async () => {
    prisma.aiTokenLog.aggregate
      .mockResolvedValueOnce({ _avg: {}, _count: { _all: 0 } })
      .mockResolvedValueOnce({ _avg: { inputTokens: 800.4, outputTokens: 90, cacheWriteTokens: 0, cacheReadTokens: 4000 }, _count: { _all: 3 } })
    expect(await replyProfile(9)).toEqual({ profile: { inputTokens: 800, outputTokens: 90, cacheWriteTokens: 0, cacheReadTokens: 4000 }, source: 'test', sampleSize: 3 })

    prisma.aiTokenLog.aggregate.mockResolvedValue({ _avg: {}, _count: { _all: 0 } })
    expect((await replyProfile(9)).source).toBe('default')
  })
})

describe('logTokens', () => {
  beforeEach(() => prisma.aiTokenLog.create.mockReset())

  it('con modelo guarda caché y costo', async () => {
    await logTokens('whatsapp_bot', null, { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 }, 9, { model: 'claude-haiku-5-5', projectId: 4 })
    expect(prisma.aiTokenLog.create.mock.calls[0][0].data).toEqual({
      service: 'whatsapp_bot', userId: null, workspaceId: 9, projectId: 4, model: 'claude-haiku-5-5',
      inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000, cacheWriteTokens: 0, costUsd: '0.000200',
    })
  })

  it('sin modelo (llamadas directas de siempre): sin costo, igual que antes', async () => {
    await logTokens('insight', 3, { input_tokens: 10, output_tokens: 5 }, 9)
    expect(prisma.aiTokenLog.create.mock.calls[0][0].data).toMatchObject({ model: null, costUsd: null, inputTokens: 10, outputTokens: 5 })
  })
})
