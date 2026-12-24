// Catálogo de modelos de Claude (lib/aiModels.js): precios, costo por llamada y
// los parámetros que manda el bot de WhatsApp con cada modelo.
const {
  priceFor, costBreakdown, costUsd, usageTokens, botRequest, botModelCatalog,
  isBotModel, DEFAULT_BOT_MODEL, FALLBACK_BETA, DEFAULT_REPLY_PROFILE,
} = require('../../src/lib/aiModels')

describe('priceFor', () => {
  it('acepta IDs con fecha', () => {
    expect(priceFor('claude-haiku-4-5-20251001')).toEqual(priceFor('claude-haiku-4-5'))
  })

  it('el prefijo más largo gana: Sonnet 5.6 no se cotiza como Sonnet 5', () => {
    expect(priceFor('claude-sonnet-5-6').cacheRead).toBe(0.10)
    expect(priceFor('claude-sonnet-5').cacheRead).toBe(0.20)
  })

  it('un modelo desconocido no tiene tarifa', () => {
    expect(priceFor('claude-desconocido-9')).toBeNull()
    expect(priceFor(null)).toBeNull()
    expect(costUsd('claude-desconocido-9', { inputTokens: 1000 })).toBeNull()
  })
})

describe('costBreakdown', () => {
  it('cobra cada tipo de token a su tarifa', () => {
    // Haiku 4.5: 1 / 5 / 1,25 / 0,10 por millón.
    const c = costBreakdown('claude-haiku-4-5', { inputTokens: 1_000_000, outputTokens: 100_000, cacheWriteTokens: 200_000, cacheReadTokens: 1_000_000 })
    expect(c.input).toBeCloseTo(1)
    expect(c.output).toBeCloseTo(0.5)
    expect(c.cacheWrite).toBeCloseTo(0.25)
    expect(c.cacheRead).toBeCloseTo(0.10)
    expect(c.total).toBeCloseTo(1.85)
  })

  it('Haiku 5.5 cobra 5 veces más con un prompt de más de 100K tokens (caché incluida)', () => {
    const short = costBreakdown('claude-haiku-5-5', { inputTokens: 50_000, cacheReadTokens: 50_000, outputTokens: 1000 })
    const long = costBreakdown('claude-haiku-5-5', { inputTokens: 50_000, cacheReadTokens: 50_001, outputTokens: 1000 })
    expect(long.total / short.total).toBeCloseTo(5, 3)
    // Sobre una suma de muchas llamadas no aplica: el recargo es por llamada.
    const summed = costBreakdown('claude-haiku-5-5', { inputTokens: 50_000, cacheReadTokens: 50_001, outputTokens: 1000 }, { aggregate: true })
    expect(summed.total).toBeCloseTo(short.total, 6)
  })

  it('usageTokens lee los campos de caché del usage de Anthropic', () => {
    expect(usageTokens({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 7, cache_read_input_tokens: 3 }))
      .toEqual({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 7, cacheReadTokens: 3 })
    expect(usageTokens({})).toEqual({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 })
  })
})

describe('botRequest', () => {
  const format = { type: 'json_schema', schema: { type: 'object' } }

  it('Haiku 5.5: sin pensamiento, effort low, sin fallback', () => {
    const { params, requestOptions } = botRequest('haiku-5-5', { messages: [], format })
    expect(params.model).toBe('claude-haiku-5-5')
    expect(params.thinking).toEqual({ type: 'disabled' })
    expect(params.output_config).toEqual({ effort: 'low', format })
    expect(params.fallbacks).toBeUndefined()
    expect(requestOptions).toEqual({})
  })

  it('Haiku 4.5: no manda effort (lo rechaza) ni thinking, igual que antes', () => {
    const { params } = botRequest('haiku-4-5', { format })
    expect(params.model).toBe('claude-haiku-4-5')
    expect(params.max_tokens).toBe(700)
    expect(params.thinking).toBeUndefined()
    expect(params.output_config).toEqual({ format })
  })

  it.each(['sonnet-5-6', 'opus-5-6'])('%s: pensamiento adaptativo (sin thinking), effort low, más margen y fallback', (key) => {
    const { params, requestOptions } = botRequest(key, { format })
    expect(params.thinking).toBeUndefined()
    expect(params.output_config.effort).toBe('low')
    expect(params.max_tokens).toBeGreaterThanOrEqual(4000)
    expect(params.fallbacks).toBe('default')
    expect(requestOptions.headers['anthropic-beta']).toBe(FALLBACK_BETA)
  })

  it('un reintento puede subir max_tokens', () => {
    expect(botRequest('haiku-5-5', {}, { maxTokens: 2048 }).params.max_tokens).toBe(2048)
  })

  it('una clave desconocida cae en el modelo por defecto', () => {
    expect(isBotModel('gpt-5')).toBe(false)
    expect(botRequest('gpt-5').params.model).toBe(botRequest(DEFAULT_BOT_MODEL).params.model)
  })
})

describe('botModelCatalog', () => {
  it('estima el costo cada 1.000 respuestas con el perfil dado', () => {
    const catalog = botModelCatalog(DEFAULT_REPLY_PROFILE)
    expect(catalog.map(m => m.key)).toEqual(['haiku-5-5', 'haiku-4-5', 'sonnet-5-6', 'opus-5-6'])
    const haiku55 = catalog.find(m => m.key === 'haiku-5-5')
    const haiku45 = catalog.find(m => m.key === 'haiku-4-5')
    // 1.500 entrada + 150 salida + 6.000 caché leída: ~USD 0,29 y ~USD 2,85 cada 1.000.
    expect(haiku55.costPer1000Usd).toBeCloseTo(0.285, 3)
    expect(haiku45.costPer1000Usd).toBeCloseTo(2.85, 3)
    expect(catalog.find(m => m.key === 'sonnet-5-6').thinks).toBe(true)
    expect(haiku55.thinks).toBe(false)
  })
})
