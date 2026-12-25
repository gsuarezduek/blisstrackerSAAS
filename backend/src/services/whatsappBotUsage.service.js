const prisma = require('../lib/prisma')
const { costBreakdown, DEFAULT_REPLY_PROFILE } = require('../lib/aiModels')
const { monthRange } = require('./whatsappUsage.service')

// Consumo de IA del bot de WhatsApp de un ámbito (Ventas: projectId null, o un proyecto),
// a partir de AiTokenLog. Tres servicios: las respuestas reales, las pruebas
// del playground y el resumen de los documentos de la base de conocimiento.
const BOT_SERVICES = ['whatsapp_bot', 'whatsapp_bot_test', 'whatsapp_bot_document']

// Antes de 2026-12-24 AiTokenLog no guardaba el modelo, y el bot solo usaba
// Haiku 4.5: esas filas se cotizan con ese modelo.
const PRE_CATALOG_MODEL = 'claude-haiku-4-5'

const DAY = 24 * 60 * 60 * 1000
const TOKEN_FIELDS = ['inputTokens', 'outputTokens', 'cacheWriteTokens', 'cacheReadTokens']

function zeroTokens() {
  return { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }
}

function zeroCost() {
  return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 }
}

function addInto(target, source, keys) {
  for (const k of keys) target[k] += Number(source?.[k]) || 0
}

/**
 * Tokens promedio por llamada del bot en los últimos 30 días, para estimar el
 * costo de cada modelo cada 1.000 respuestas. Usa las respuestas reales; si
 * todavía no hay, las pruebas del playground; si tampoco, un perfil típico.
 */
async function replyProfile(workspaceId, { projectId = null, now = new Date() } = {}) {
  for (const [service, source] of [['whatsapp_bot', 'real'], ['whatsapp_bot_test', 'test']]) {
    const agg = await prisma.aiTokenLog.aggregate({
      where: { workspaceId, projectId, service, createdAt: { gte: new Date(now - 30 * DAY) } },
      _avg: { inputTokens: true, outputTokens: true, cacheWriteTokens: true, cacheReadTokens: true },
      _count: { _all: true },
    })
    const count = agg._count?._all || 0
    if (count > 0) {
      const profile = Object.fromEntries(TOKEN_FIELDS.map(k => [k, Math.round(agg._avg[k] || 0)]))
      return { profile, source, sampleSize: count }
    }
  }
  return { profile: { ...DEFAULT_REPLY_PROFILE }, source: 'default', sampleSize: 0 }
}

/**
 * Consumo del mes (YYYY-MM): tokens por tipo y su costo en USD, total y por
 * servicio. El total suma el `costUsd` guardado en cada fila (el precio del día
 * en que se registró); el desglose por tipo de token se calcula con la tarifa
 * actual, así que si Anthropic cambia un precio a mitad de mes puede diferir
 * por centavos del total.
 */
// `allScopes`: todos los bots del workspace (Ventas y proyectos), para SuperAdmin.
async function monthlyUsage(workspaceId, month, { projectId = null, allScopes = false } = {}) {
  const { start, end } = monthRange(month)
  const rows = await prisma.aiTokenLog.groupBy({
    by: ['service', 'model'],
    where: { workspaceId, ...(allScopes ? {} : { projectId }), service: { in: BOT_SERVICES }, createdAt: { gte: start, lte: end } },
    _sum: { inputTokens: true, outputTokens: true, cacheWriteTokens: true, cacheReadTokens: true, costUsd: true },
    _count: { _all: true },
  })

  const tokens = zeroTokens()
  const cost = zeroCost()
  const byService = Object.fromEntries(BOT_SERVICES.map(s => [s, { calls: 0, tokens: zeroTokens(), costUsd: 0 }]))
  let total = 0

  for (const r of rows) {
    const sums = Object.fromEntries(TOKEN_FIELDS.map(k => [k, r._sum[k] || 0]))
    const breakdown = costBreakdown(r.model || PRE_CATALOG_MODEL, sums, { aggregate: true }) || zeroCost()
    // Filas sin costo guardado (anteriores al registro de costo): se cotizan ahora.
    const rowTotal = r._sum.costUsd != null && r.model ? Number(r._sum.costUsd) : breakdown.total
    addInto(tokens, sums, TOKEN_FIELDS)
    addInto(cost, breakdown, ['input', 'output', 'cacheWrite', 'cacheRead'])
    total += rowTotal
    const svc = byService[r.service]
    svc.calls += r._count?._all || 0
    addInto(svc.tokens, sums, TOKEN_FIELDS)
    svc.costUsd += rowTotal
  }
  cost.total = total
  return { month, tokens, cost, byService }
}

module.exports = { replyProfile, monthlyUsage, BOT_SERVICES, PRE_CATALOG_MODEL }
