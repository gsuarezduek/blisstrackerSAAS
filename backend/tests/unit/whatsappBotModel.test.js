// El bot de WhatsApp con el modelo elegido (lib/aiModels.js): salida
// estructurada, cortes por max_tokens, negativas del modelo y consumo de cada
// respuesta (services/whatsappBot.service.js generateBotReply).
jest.mock('../../src/lib/prisma', () => ({ service: { findMany: jest.fn().mockResolvedValue([]) } }))
jest.mock('../../src/lib/claude', () => ({ createMessage: jest.fn() }))
jest.mock('../../src/services/whatsappBotDocument.service', () => ({ buildKnowledgeBlock: jest.fn().mockResolvedValue('') }))
jest.mock('../../src/services/whatsappNotify.service', () => ({ notifyWhatsappConversation: jest.fn() }))
jest.mock('../../src/controllers/ventas/_shared', () => ({ logLeadEvent: jest.fn() }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))

const { createMessage } = require('../../src/lib/claude')
const { generateBotReply, DEFAULT_HANDOFF_MESSAGE, REPLY_SCHEMA } = require('../../src/services/whatsappBot.service')

const reply = (over = {}) => JSON.stringify({
  reply: 'Hola, sí: abrimos de 9 a 18.', escalate: false, escalateReason: null,
  insights: { industry: null, website: null, contactEmail: null, summary: null }, ...over,
})
const message = ({ text = reply(), stop_reason = 'end_turn', model = 'claude-haiku-5-5', usage, ...rest } = {}) => ({
  model, stop_reason,
  content: text == null ? [] : [{ type: 'text', text }],
  usage: usage || { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 },
  ...rest,
})
const run = (config = {}, extra = {}) => generateBotReply({
  workspaceId: 9, config: { model: 'haiku-5-5', ...config }, transcript: 'Cliente: ¿A qué hora abren?', contact: null,
  lastClientMessage: '¿A qué hora abren?', ...extra,
})

beforeEach(() => jest.clearAllMocks())

describe('generateBotReply con el catálogo de modelos', () => {
  it('pide salida estructurada con el modelo de la config', async () => {
    createMessage.mockResolvedValue(message())
    const result = await run({ model: 'sonnet-5-6' })

    const [params, opts] = createMessage.mock.calls[0]
    expect(params.model).toBe('claude-sonnet-5-6')
    expect(params.output_config.format).toEqual({ type: 'json_schema', schema: REPLY_SCHEMA })
    expect(params.fallbacks).toBe('default')
    expect(opts).toMatchObject({ workspaceId: 9, source: 'whatsapp_bot' })
    expect(opts.requestOptions.headers['anthropic-beta']).toBeTruthy()
    expect(result.replyText).toBe('Hola, sí: abrimos de 9 a 18.')
    expect(result.raw).toBeUndefined()
  })

  it('un modelo desconocido en la config cae en Haiku 5.5', async () => {
    createMessage.mockResolvedValue(message())
    await run({ model: 'gpt-5' })
    expect(createMessage.mock.calls[0][0].model).toBe('claude-haiku-5-5')
  })

  it('el playground registra aparte', async () => {
    createMessage.mockResolvedValue(message())
    await run({}, { source: 'whatsapp_bot_test' })
    expect(createMessage.mock.calls[0][1].source).toBe('whatsapp_bot_test')
  })

  it('devuelve el consumo y el costo de la respuesta', async () => {
    createMessage.mockResolvedValue(message())
    const { usage } = await run()
    expect(usage).toMatchObject({ calls: 1, model: 'claude-haiku-5-5', inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000 })
    // 1000 × 0,10 + 100 × 0,50 + 5000 × 0,01 por millón
    expect(usage.costUsd).toBeCloseTo(0.0002, 6)
  })

  it('cortada por max_tokens: no se manda, se reintenta con el doble de margen', async () => {
    createMessage
      .mockResolvedValueOnce(message({ text: '{"reply": "Hola, sí: abri', stop_reason: 'max_tokens' }))
      .mockResolvedValueOnce(message())
    const result = await run()
    expect(createMessage).toHaveBeenCalledTimes(2)
    expect(createMessage.mock.calls[1][0].max_tokens).toBe(createMessage.mock.calls[0][0].max_tokens * 2)
    expect(result.replyText).toBe('Hola, sí: abrimos de 9 a 18.')
    expect(result.usage.calls).toBe(2)
  })

  it('cortada dos veces: pasa a un humano en vez de mandar algo a medias', async () => {
    createMessage.mockResolvedValue(message({ text: '{"reply": "Hola', stop_reason: 'max_tokens' }))
    const result = await run({ handoffMessage: 'Ya te escribe alguien' })
    expect(createMessage).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ replyText: 'Ya te escribe alguien', escalate: true, escalateTrigger: 'incomplete' })
  })

  it('fuera de formato (schema_enforcement_failed): otro intento', async () => {
    createMessage
      .mockResolvedValueOnce(message({ text: '{"reply": 1}', stop_reason: 'schema_enforcement_failed' }))
      .mockResolvedValueOnce(message())
    expect((await run()).replyText).toBe('Hola, sí: abrimos de 9 a 18.')
  })

  it('el modelo se niega: aviso neutro y a un humano, con el motivo', async () => {
    createMessage.mockResolvedValue(message({ text: null, stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }))
    const result = await run()
    expect(createMessage).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ replyText: DEFAULT_HANDOFF_MESSAGE, escalate: true, escalateTrigger: 'refusal' })
    expect(result.escalateReason).toContain('cyber')
  })

  it('la respuesta empieza con bloques de pensamiento (Sonnet/Opus): toma el texto', async () => {
    createMessage.mockResolvedValue({ ...message(), content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: reply() }] })
    expect((await run({ model: 'opus-5-6' })).replyText).toBe('Hola, sí: abrimos de 9 a 18.')
  })

  it('la llamada falla (presupuesto, red): null, como antes', async () => {
    createMessage.mockRejectedValue(Object.assign(new Error('budget'), { status: 429 }))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run()).toBeNull()
    spy.mockRestore()
  })

  it('palabra prohibida: reintenta con los mismos campos y suma el consumo de las dos', async () => {
    createMessage
      .mockResolvedValueOnce(message({ text: reply({ reply: 'Te hago un descuento' }) }))
      .mockResolvedValueOnce(message())
    const result = await run({ blockedWords: ['descuento'] })
    expect(createMessage).toHaveBeenCalledTimes(2)
    expect(createMessage.mock.calls[1][0].messages.at(-1).content).toContain('descuento')
    expect(result.replyText).toBe('Hola, sí: abrimos de 9 a 18.')
    expect(result.usage.calls).toBe(2)
  })
})
