// Catálogo de modelos de Claude: precios (para cotizar cada llamada al
// registrarla en AiTokenLog) y modelos elegibles para el bot de WhatsApp, con
// los parámetros que necesita cada uno.
//
// Precios en USD por millón de tokens, verificados en la página de precios de
// Anthropic el 2026-12-24 (https://platform.claude.com/docs/en/about-claude/pricing).
// Si Anthropic cambia una tarifa, se cambia acá: el costo se calcula al
// registrar (AiTokenLog.costUsd), así que la historia no se reescribe.
// `cacheWrite` es la escritura de caché de 5 minutos (la única que usamos).

const PRICES = {
  'claude-opus-5-6':   { input: 4,    output: 20,   cacheWrite: 5,     cacheRead: 0.20 },
  'claude-opus-5-5':   { input: 4,    output: 20,   cacheWrite: 5,     cacheRead: 0.20 },
  'claude-opus-5':     { input: 5,    output: 25,   cacheWrite: 6.25,  cacheRead: 0.50 },
  'claude-sonnet-5-6': { input: 2,    output: 10,   cacheWrite: 2.50,  cacheRead: 0.10 },
  'claude-sonnet-5-5': { input: 2,    output: 10,   cacheWrite: 2.50,  cacheRead: 0.10 },
  'claude-sonnet-5':   { input: 2,    output: 10,   cacheWrite: 2.50,  cacheRead: 0.20 },
  'claude-sonnet-4-6': { input: 3,    output: 15,   cacheWrite: 3.75,  cacheRead: 0.30 },
  // Haiku 5.5 cobra 5 veces más si el prompt (entrada + caché) pasa los 100K tokens.
  'claude-haiku-5-5':  { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01, longContext: { overTokens: 100_000, multiplier: 5 } },
  'claude-haiku-4-5':  { input: 1,    output: 5,    cacheWrite: 1.25,  cacheRead: 0.10 },
}

// El prefijo más largo primero: 'claude-sonnet-5-6' no tiene que caer en 'claude-sonnet-5'.
const PRICE_IDS = Object.keys(PRICES).sort((a, b) => b.length - a.length)

/** Tarifa del modelo (acepta IDs con fecha, ej. 'claude-haiku-4-5-20251001'), o null si no se conoce. */
function priceFor(modelId) {
  if (!modelId) return null
  const id = PRICE_IDS.find(p => modelId === p || modelId.startsWith(`${p}-`))
  return id ? PRICES[id] : null
}

/** Normaliza el `usage` de Anthropic a los cuatro conteos que se registran. */
function usageTokens(usage = {}) {
  return {
    inputTokens:      usage.input_tokens ?? 0,
    outputTokens:     usage.output_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens:  usage.cache_read_input_tokens ?? 0,
  }
}

/**
 * Costo en USD de una llamada, desglosado por tipo de token. `tokens` usa los
 * nombres de AiTokenLog ({ inputTokens, outputTokens, cacheWriteTokens,
 * cacheReadTokens }). null si el modelo no está en la tabla (se cotiza aparte,
 * con la tarifa legacy de SuperAdmin).
 *
 * `aggregate: true` para sumas de muchas llamadas: el recargo por prompt largo
 * de Haiku 5.5 es por llamada, y sobre una suma se aplicaría siempre.
 */
function costBreakdown(modelId, tokens, { aggregate = false } = {}) {
  const price = priceFor(modelId)
  if (!price) return null
  const t = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, ...tokens }
  const promptTokens = t.inputTokens + t.cacheWriteTokens + t.cacheReadTokens
  const k = !aggregate && price.longContext && promptTokens > price.longContext.overTokens ? price.longContext.multiplier : 1
  const part = (n, perM) => (n / 1_000_000) * perM * k
  const input      = part(t.inputTokens, price.input)
  const output     = part(t.outputTokens, price.output)
  const cacheWrite = part(t.cacheWriteTokens, price.cacheWrite)
  const cacheRead  = part(t.cacheReadTokens, price.cacheRead)
  return { input, output, cacheWrite, cacheRead, total: input + output + cacheWrite + cacheRead }
}

function costUsd(modelId, tokens) {
  return costBreakdown(modelId, tokens)?.total ?? null
}

// ─── Modelos del bot de WhatsApp ─────────────────────────────────────────────
//
// `bot` son los parámetros de la llamada:
// - `thinking`: Haiku 5.5 lo apaga (`disabled`, válido con effort ≤ high);
//   Sonnet y Opus 5.6 piensan siempre (adaptive) y solo se regula con effort;
//   Haiku 4.5 no piensa si no se le pide.
// - `effort`: Haiku 4.5 no lo acepta (400).
// - `maxTokens`: el pensamiento consume `max_tokens` y se cobra como salida,
//   así que los modelos que piensan necesitan más margen o la respuesta sale
//   cortada.
// - `fallbacks`: si el modelo se niega (`stop_reason: 'refusal'`), el servidor
//   reintenta con otro modelo en la misma llamada. Solo Sonnet y Opus: Haiku 5.5
//   no tiene fallback del lado del servidor.
const BOT_MODELS = {
  'haiku-5-5': {
    id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5',
    description: 'El más barato y rápido. Alcanza para la atención de todos los días.',
    bot: { thinking: { type: 'disabled' }, effort: 'low', maxTokens: 1024, fallbacks: false },
  },
  'haiku-4-5': {
    id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5',
    description: 'El modelo de siempre del bot. Unas 10 veces más caro que Haiku 5.5.',
    bot: { thinking: null, effort: null, maxTokens: 700, fallbacks: false },
  },
  'sonnet-5-6': {
    id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6',
    description: 'Más criterio para consultas complejas o rubros con mucha información.',
    bot: { thinking: null, effort: 'low', maxTokens: 4000, fallbacks: true },
  },
  'opus-5-6': {
    id: 'claude-opus-5-6', name: 'Claude Opus 5.6',
    description: 'El más capaz. Rara vez hace falta para un chat de atención.',
    bot: { thinking: null, effort: 'low', maxTokens: 4000, fallbacks: true },
  },
}

// Configs nuevas. La de Ventas que ya existía quedó en Haiku 4.5 (migración
// 20261224140000_ai_token_cost_and_bot_model) para no cambiar su
// comportamiento sin aviso.
const DEFAULT_BOT_MODEL = 'haiku-5-5'
const LEGACY_BOT_MODEL = 'haiku-4-5'

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

function isBotModel(key) {
  return Object.prototype.hasOwnProperty.call(BOT_MODELS, key)
}

function botModel(key) {
  return BOT_MODELS[key] || BOT_MODELS[DEFAULT_BOT_MODEL]
}

/**
 * Parámetros de la llamada del bot para `key` (con `extra` = system, messages,
 * output format…) y las opciones del request (el header beta del fallback).
 * `maxTokens` permite subir el tope en un reintento por `max_tokens`.
 */
function botRequest(key, extra = {}, { maxTokens } = {}) {
  const m = botModel(key)
  const { format, ...rest } = extra
  const params = { model: m.id, max_tokens: maxTokens || m.bot.maxTokens, ...rest }
  if (m.bot.thinking) params.thinking = m.bot.thinking
  const outputConfig = {}
  if (m.bot.effort) outputConfig.effort = m.bot.effort
  if (format) outputConfig.format = format
  if (Object.keys(outputConfig).length) params.output_config = outputConfig
  const requestOptions = {}
  if (m.bot.fallbacks) {
    params.fallbacks = 'default'
    requestOptions.headers = { 'anthropic-beta': FALLBACK_BETA }
  }
  return { params, requestOptions }
}

// Perfil de tokens de una respuesta típica del bot, para estimar antes de
// tener datos propios: prompt fijo de ~6K tokens leído de la caché, ~1,5K de
// conversación y ~150 de respuesta.
const DEFAULT_REPLY_PROFILE = { inputTokens: 1500, outputTokens: 150, cacheWriteTokens: 0, cacheReadTokens: 6000 }

/** Catálogo para la interfaz: precios y costo estimado cada 1.000 respuestas con `profile`. */
function botModelCatalog(profile = DEFAULT_REPLY_PROFILE) {
  return Object.entries(BOT_MODELS).map(([key, m]) => {
    const price = priceFor(m.id)
    return {
      key, id: m.id, name: m.name, description: m.description,
      prices: { input: price.input, output: price.output, cacheWrite: price.cacheWrite, cacheRead: price.cacheRead },
      thinks: !m.bot.thinking && Boolean(m.bot.effort), // Sonnet/Opus: el pensamiento suma salida
      costPer1000Usd: costUsd(m.id, profile) * 1000,
    }
  })
}

module.exports = {
  PRICES, priceFor, usageTokens, costBreakdown, costUsd,
  BOT_MODELS, DEFAULT_BOT_MODEL, LEGACY_BOT_MODEL, FALLBACK_BETA, DEFAULT_REPLY_PROFILE,
  isBotModel, botModel, botRequest, botModelCatalog,
}
