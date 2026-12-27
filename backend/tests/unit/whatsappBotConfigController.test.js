// Controller del bot de WhatsApp (controllers/whatsapp/bot.controller.js): el
// modelo elegido al guardar y en el playground, y los endpoints de catálogo de
// modelos y de consumo del mes.
jest.mock('../../src/lib/prisma', () => ({
  whatsappBotConfig: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  whatsappBotConfigEvent: { create: jest.fn() },
}))
jest.mock('../../src/services/whatsappBot.service', () => ({
  DEFAULT_PROMPT: 'prompt', DEFAULT_HANDOFF_MESSAGE: 'handoff', MAX_AGENT_WAIT_MINS: 30,
  generateBotReply: jest.fn(), buildTranscript: jest.fn(() => 'Cliente: hola'), listEscalations: jest.fn(),
}))
jest.mock('../../src/services/whatsappBotDocument.service', () => ({}))
jest.mock('../../src/services/whatsappBotUsage.service', () => ({ replyProfile: jest.fn(), monthlyUsage: jest.fn() }))
jest.mock('../../src/services/whatsappMetaCost.service', () => ({ estimateMetaCost: jest.fn() }))
jest.mock('../../src/lib/tokenBudget', () => ({ getTokenBudget: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { generateBotReply } = require('../../src/services/whatsappBot.service')
const { replyProfile, monthlyUsage } = require('../../src/services/whatsappBotUsage.service')
const { estimateMetaCost } = require('../../src/services/whatsappMetaCost.service')

// Lo que se guardó en la config del bot (lib/whatsappScope.js upsertBotConfig:
// crea si no había, actualiza si había).
const savedData = () => (prisma.whatsappBotConfig.update.mock.calls[0] || prisma.whatsappBotConfig.create.mock.calls[0])[0].data
const { getTokenBudget } = require('../../src/lib/tokenBudget')
const bot = require('../../src/controllers/whatsapp/bot.controller')

function makeRes() {
  const res = {}
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}
const req = (over = {}) => ({ workspace: { id: 9, timezone: 'America/Argentina/Buenos_Aires' }, user: { userId: 4 }, body: {}, query: {}, ...over })

beforeEach(() => {
  jest.clearAllMocks()
  prisma.whatsappBotConfig.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }))
  prisma.whatsappBotConfig.update.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }))
})

describe('PUT /whatsapp/bot (modelo)', () => {
  it('un modelo que no está en el catálogo: 400', async () => {
    const res = makeRes()
    await bot.saveBotConfig(req({ body: { enabled: true, model: 'gpt-5' } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json.mock.calls[0][0].code).toBe('INVALID_BOT_MODEL')
    expect(prisma.whatsappBotConfig.create).not.toHaveBeenCalled()
  })

  it('guarda el modelo elegido', async () => {
    await bot.saveBotConfig(req({ body: { enabled: true, model: 'sonnet-5-6' } }), makeRes(), jest.fn())
    expect(savedData().model).toBe('sonnet-5-6')
  })

  it('sin `model` (un cliente viejo) no pisa el que estaba', async () => {
    await bot.saveBotConfig(req({ body: { enabled: true } }), makeRes(), jest.fn())
    expect(savedData()).not.toHaveProperty('model')
  })
})

describe('PUT /whatsapp/bot (horario, retiro y tope)', () => {
  const save = async (body) => {
    const res = makeRes()
    await bot.saveBotConfig(req({ body: { enabled: true, ...body } }), res, jest.fn())
    return res
  }

  it('guarda el horario normalizado, el aviso, la regla y el tope', async () => {
    await save({
      scheduleMode: 'hours', schedule: [{ day: 2, from: '09:00', to: '18:00' }, { day: 1, from: '09:00', to: '18:00' }],
      outOfHoursMessage: '  Volvemos a las 9  ', stopOnHumanReply: true, monthlyCostCapUsd: '25',
    })
    expect(savedData()).toMatchObject({
      scheduleMode: 'hours',
      schedule: [{ day: 1, from: '09:00', to: '18:00' }, { day: 2, from: '09:00', to: '18:00' }],
      outOfHoursMessage: 'Volvemos a las 9', stopOnHumanReply: true, monthlyCostCapUsd: 25,
    })
  })

  it('en horario sin ninguna franja: 400', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue({ schedule: [] })
    const res = await save({ scheduleMode: 'hours' })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json.mock.calls[0][0].code).toBe('INVALID_SCHEDULE')
    expect(prisma.whatsappBotConfig.create).not.toHaveBeenCalled()
  })

  it('una franja mal cargada o un tope negativo: 400', async () => {
    expect((await save({ schedule: [{ day: 1, from: '18:00', to: '09:00' }] })).status).toHaveBeenCalledWith(400)
    const res = await save({ monthlyCostCapUsd: -5 })
    expect(res.json.mock.calls[0][0].code).toBe('INVALID_COST_CAP')
  })

  it('sin los campos nuevos (un cliente viejo) no pisa lo guardado', async () => {
    await save({})
    const update = savedData()
    for (const k of ['scheduleMode', 'schedule', 'outOfHoursMessage', 'stopOnHumanReply', 'monthlyCostCapUsd']) expect(update).not.toHaveProperty(k)
  })
})

describe('POST /whatsapp/bot/test', () => {
  const body = (config = {}) => ({ config: { prompt: 'p', ...config }, messages: [{ role: 'cliente', text: 'hola' }] })

  it('prueba con el modelo del formulario y registra como prueba; devuelve el consumo', async () => {
    generateBotReply.mockResolvedValue({ replyText: 'Hola', usage: { calls: 1, costUsd: 0.0002 } })
    const res = makeRes()
    await bot.testBotConfig(req({ body: body({ model: 'opus-5-6' }) }), res, jest.fn())
    const args = generateBotReply.mock.calls[0][0]
    expect(args.config.model).toBe('opus-5-6')
    expect(args.source).toBe('whatsapp_bot_test')
    expect(res.json.mock.calls[0][0].usage).toEqual({ calls: 1, costUsd: 0.0002 })
  })

  it('sin modelo en el formulario usa el guardado', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue({ model: 'haiku-4-5' })
    generateBotReply.mockResolvedValue({ replyText: 'Hola' })
    await bot.testBotConfig(req({ body: body() }), makeRes(), jest.fn())
    expect(generateBotReply.mock.calls[0][0].config.model).toBe('haiku-4-5')
  })

  it('con el tope del mes alcanzado, la prueba no se corre (es plata real)', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue({ model: 'haiku-5-5', monthlyCostCapUsd: '2.00' })
    monthlyUsage.mockResolvedValue({ cost: { total: 2.4 } })
    const res = makeRes()
    await bot.testBotConfig(req({ body: body() }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json.mock.calls[0][0].code).toBe('BOT_COST_CAP_REACHED')
    expect(generateBotReply).not.toHaveBeenCalled()
  })

  it('sin config guardada, el modelo por defecto', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(null)
    generateBotReply.mockResolvedValue({ replyText: 'Hola' })
    await bot.testBotConfig(req({ body: body({ model: 'cualquiera' }) }), makeRes(), jest.fn())
    expect(generateBotReply.mock.calls[0][0].config.model).toBe('haiku-5-5')
  })
})

describe('GET /whatsapp/bot/models', () => {
  it('catálogo cotizado con el perfil real del bot y el modelo guardado', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue({ model: 'haiku-4-5' })
    replyProfile.mockResolvedValue({ profile: { inputTokens: 1000, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0 }, source: 'real', sampleSize: 40 })
    const res = makeRes()
    await bot.getBotModels(req(), res, jest.fn())
    const out = res.json.mock.calls[0][0]
    expect(out.current).toBe('haiku-4-5')
    expect(out.profile).toMatchObject({ source: 'real', sampleSize: 40, inputTokens: 1000 })
    // Haiku 4.5: 1000 × 1 + 100 × 5 por millón = USD 0,0015 por respuesta.
    expect(out.models.find(m => m.key === 'haiku-4-5').costPer1000Usd).toBeCloseTo(1.5, 6)
  })

  it('sin config guardada: el modelo por defecto', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValue(null)
    replyProfile.mockResolvedValue({ profile: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }, source: 'default', sampleSize: 0 })
    const res = makeRes()
    await bot.getBotModels(req(), res, jest.fn())
    expect(res.json.mock.calls[0][0].current).toBe('haiku-5-5')
  })
})

describe('GET /whatsapp/bot/usage', () => {
  it('consumo de IA y estimación de Meta del mes pedido (un mes pasado, sin tope)', async () => {
    monthlyUsage.mockResolvedValue({ month: '2026-11', cost: { total: 1 } })
    estimateMetaCost.mockResolvedValue({ totalUsd: 2 })
    const res = makeRes()
    await bot.getBotUsage(req({ query: { month: '2026-11' } }), res, jest.fn())
    expect(monthlyUsage).toHaveBeenCalledWith(9, '2026-11', { projectId: null })
    // Los números de Ventas (ámbito del router, lib/whatsappScope.js).
    expect(estimateMetaCost).toHaveBeenCalledWith(9, '2026-11', { projectId: null })
    expect(res.json.mock.calls[0][0]).toEqual({ month: '2026-11', ai: { month: '2026-11', cost: { total: 1 } }, meta: { totalUsd: 2 }, budget: null })
    expect(getTokenBudget).not.toHaveBeenCalled()
  })

  it('sin mes: el actual en la zona del workspace, con el tope de tokens', async () => {
    monthlyUsage.mockResolvedValue({})
    estimateMetaCost.mockResolvedValue({})
    getTokenBudget.mockResolvedValue({ used: 10, limit: 100, pct: 10, status: 'ok' })
    const res = makeRes()
    await bot.getBotUsage(req(), res, jest.fn())
    expect(monthlyUsage.mock.calls[0][1]).toMatch(/^\d{4}-\d{2}$/)
    expect(res.json.mock.calls[0][0].budget).toMatchObject({ used: 10, limit: 100 })
  })

  it('un mes mal formado: 400', async () => {
    const res = makeRes()
    await bot.getBotUsage(req({ query: { month: '2026-13' } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)
    expect(monthlyUsage).not.toHaveBeenCalled()
  })
})
