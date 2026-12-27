// Guardar y probar la configuración del bot de WhatsApp, separado de quién lo
// pide (mismo criterio que whatsappConversationActions.service.js): lo usan
// bot.controller.js (equipo y agentes) y el portal del cliente, que no tiene
// req.user. Cada guardado y cada prueba quedan en WhatsappBotConfigEvent con
// el actor y los campos tocados. Ver docs/claude/whatsapp.md.
const prisma = require('../lib/prisma')
const { DEFAULT_PROMPT, DEFAULT_HANDOFF_MESSAGE, MAX_AGENT_WAIT_MINS, generateBotReply, buildTranscript } = require('./whatsappBot.service')
const { isBotModel, DEFAULT_BOT_MODEL } = require('../lib/aiModels')
const rules = require('./whatsappBotRules.service')
const { findBotConfig, upsertBotConfig } = require('../lib/whatsappScope')
const { actionError } = require('./whatsappConversationActions.service')

const MAX_WORDS_PER_LIST = 50
const MAX_WORD_LENGTH = 100
const MAX_EXAMPLES = 20
const MAX_EXAMPLE_FIELD_LENGTH = 500

// Lo que devuelve GET /bot cuando nunca se guardó nada.
const DEFAULT_CONFIG = {
  enabled: false, onlyNewConversations: false, agentWaitMins: 0, prompt: DEFAULT_PROMPT, blockedWords: [], escalationWords: [], examples: [],
  handoffMessage: DEFAULT_HANDOFF_MESSAGE, model: DEFAULT_BOT_MODEL,
  scheduleMode: 'always', schedule: [], outOfHoursMessage: null, stopOnHumanReply: false, monthlyCostCapUsd: null,
}

const CONFIG_FIELDS = Object.keys(DEFAULT_CONFIG)

// Arrays de strings cargados a mano (blockedWords/escalationWords): trim,
// descarta vacíos, corta longitud y cantidad (no inflar el prompt de cada mensaje).
function sanitizeWordList(input) {
  if (!Array.isArray(input)) return []
  return input
    .map(w => String(w || '').trim().slice(0, MAX_WORD_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_WORDS_PER_LIST)
}

// Ejemplos few-shot { question, answer }: mismo criterio.
function sanitizeExamples(input) {
  if (!Array.isArray(input)) return []
  return input
    .map(e => ({
      question: String(e?.question || '').trim().slice(0, MAX_EXAMPLE_FIELD_LENGTH),
      answer: String(e?.answer || '').trim().slice(0, MAX_EXAMPLE_FIELD_LENGTH),
    }))
    .filter(e => e.question && e.answer)
    .slice(0, MAX_EXAMPLES)
}

/**
 * Valida el body de PUT /bot y arma el `data` a guardar. Lo agregado después
 * de la primera versión (modelo, horario, regla de retiro y tope) es opcional:
 * si no viene, queda lo que estaba. Lanza actionError si algo no vale.
 */
async function buildBotConfigData(body, { workspaceId, projectId = null }) {
  const { enabled, onlyNewConversations, agentWaitMins, prompt, blockedWords, escalationWords, examples, handoffMessage, model } = body
  const { scheduleMode, schedule, outOfHoursMessage, stopOnHumanReply, monthlyCostCapUsd } = body
  if (model !== undefined && !isBotModel(model)) throw actionError(400, { error: 'Modelo desconocido', code: 'INVALID_BOT_MODEL' })
  const rulesData = {}
  if (scheduleMode !== undefined) {
    if (!rules.SCHEDULE_MODES.includes(scheduleMode)) throw actionError(400, { error: 'Modo de horario inválido', code: 'INVALID_SCHEDULE' })
    rulesData.scheduleMode = scheduleMode
  }
  if (schedule !== undefined) {
    const parsed = rules.sanitizeSchedule(schedule)
    if (!parsed.ok) throw actionError(400, { error: parsed.error, code: 'INVALID_SCHEDULE' })
    rulesData.schedule = parsed.schedule
  }
  if (rulesData.scheduleMode === 'hours') {
    const ranges = rulesData.schedule ?? (await findBotConfig(workspaceId, projectId, { select: { schedule: true } }))?.schedule
    if (!Array.isArray(ranges) || ranges.length === 0) {
      throw actionError(400, { error: 'Para atender solo en horario, cargá al menos una franja', code: 'INVALID_SCHEDULE' })
    }
  }
  if (outOfHoursMessage !== undefined) rulesData.outOfHoursMessage = String(outOfHoursMessage || '').trim().slice(0, 500) || null
  if (stopOnHumanReply !== undefined) rulesData.stopOnHumanReply = Boolean(stopOnHumanReply)
  if (monthlyCostCapUsd !== undefined) {
    const cap = rules.sanitizeCostCap(monthlyCostCapUsd)
    if (!cap.ok) throw actionError(400, { error: cap.error, code: 'INVALID_COST_CAP' })
    rulesData.monthlyCostCapUsd = cap.value
  }
  return {
    enabled: Boolean(enabled),
    onlyNewConversations: Boolean(onlyNewConversations),
    // Minutos que el bot espera a que un agente de IA tome la conversación (0 = al instante)
    agentWaitMins: Math.min(Math.max(Math.round(Number(agentWaitMins) || 0), 0), MAX_AGENT_WAIT_MINS),
    prompt: prompt?.trim() || null,
    blockedWords: sanitizeWordList(blockedWords),
    escalationWords: sanitizeWordList(escalationWords),
    examples: sanitizeExamples(examples),
    handoffMessage: handoffMessage?.trim().slice(0, 500) || null,
    ...(model !== undefined ? { model } : {}),
    ...rulesData,
  }
}

function normalizeForCompare(key, value) {
  if (key === 'monthlyCostCapUsd') return value == null ? null : Number(value)
  if (key === 'model') return value || DEFAULT_BOT_MODEL
  if (value === undefined) return DEFAULT_CONFIG[key] ?? null
  return value
}

/** Campos que cambian entre la config guardada (o los defaults) y `data`. */
function changedFields(before, data) {
  const base = before || DEFAULT_CONFIG
  return Object.keys(data).filter(key => CONFIG_FIELDS.includes(key)
    && JSON.stringify(normalizeForCompare(key, base[key])) !== JSON.stringify(normalizeForCompare(key, data[key])))
}

function actorEventData(actor) {
  if (actor.type === 'portal') {
    return { actorType: 'portal', portalContactId: actor.contact.id, actorLabel: actor.contact.name || actor.contact.email }
  }
  return {
    actorType: actor.type === 'agent' ? 'agent' : 'user',
    userId: actor.userId ?? null,
    agentId: actor.type === 'agent' ? actor.agentId : null,
    agentName: actor.type === 'agent' ? (actor.agentName ?? null) : null,
  }
}

// Best-effort: el cambio ya se hizo; un registro caído no lo deshace.
async function recordBotEvent({ workspaceId, projectId = null, kind, actor, fields = [] }) {
  try {
    await prisma.whatsappBotConfigEvent.create({
      data: { workspaceId, projectId, kind, fields, ...actorEventData(actor) },
    })
  } catch (err) {
    console.error('[WhatsApp Bot] no se pudo registrar el evento de configuración:', err.message)
  }
}

/**
 * Guarda la config del bot del ámbito. Devuelve { before, config, fields }
 * (fields = lo que cambió, vacío si nada) para que el que llama avise lo que
 * corresponda.
 */
async function saveBotConfig({ workspaceId, projectId = null, body, actor }) {
  const data = await buildBotConfigData(body, { workspaceId, projectId })
  const before = await findBotConfig(workspaceId, projectId)
  const config = await upsertBotConfig(workspaceId, projectId, data)
  const fields = changedFields(before, data)
  if (fields.length) await recordBotEvent({ workspaceId, projectId, kind: 'config', actor, fields })
  return { before, config, fields }
}

/**
 * Prueba del playground: corre `generateBotReply` con la config que se manda
 * (no la guardada) contra una conversación de ejemplo, sin mandar nada por
 * WhatsApp. Gasta tokens reales: cuenta para el tope del bot y lo respeta.
 */
async function runBotTest({ workspaceId, projectId = null, tz = null, config, messages, actor }) {
  if (!config || !Array.isArray(messages) || messages.length === 0) throw actionError(400, { error: 'Falta config o messages' })
  const saved = await findBotConfig(workspaceId, projectId, { select: { model: true, monthlyCostCapUsd: true } })
  const cap = await rules.capStatus(saved, workspaceId, { projectId, tz })
  if (cap.reached) {
    throw actionError(429, { error: `El bot llegó a su tope mensual de USD ${cap.capUsd}: subilo en "Horario y reglas" para seguir probando.`, code: 'BOT_COST_CAP_REACHED' })
  }
  const model = isBotModel(config.model) ? config.model : (saved?.model || DEFAULT_BOT_MODEL)
  const safeConfig = {
    model,
    prompt: config.prompt || null,
    blockedWords: sanitizeWordList(config.blockedWords),
    escalationWords: sanitizeWordList(config.escalationWords),
    examples: sanitizeExamples(config.examples),
    handoffMessage: config.handoffMessage || null,
  }
  const history = messages.slice(0, 30).map(m => ({
    direction: m.role === 'cliente' ? 'in' : 'out',
    content: String(m.text || '').slice(0, 2000),
    senderType: m.role === 'cliente' ? 'contact' : 'bot',
  }))
  const transcript = buildTranscript(history)
  const lastClientMessage = [...history].reverse().find(m => m.direction === 'in')?.content || ''

  const result = await generateBotReply({
    workspaceId, projectId, config: safeConfig, transcript, contact: null, lastClientMessage, source: 'whatsapp_bot_test',
  })
  if (!result?.replyText) throw actionError(502, { error: 'No se pudo generar una respuesta de prueba (revisá el presupuesto de IA del workspace).' })
  await recordBotEvent({ workspaceId, projectId, kind: 'test', actor })
  return result
}

module.exports = {
  DEFAULT_CONFIG, CONFIG_FIELDS, sanitizeWordList, sanitizeExamples,
  buildBotConfigData, changedFields, recordBotEvent, saveBotConfig, runBotTest,
}
