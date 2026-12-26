const { DEFAULT_PROMPT, DEFAULT_HANDOFF_MESSAGE, MAX_AGENT_WAIT_MINS, generateBotReply, buildTranscript, listEscalations } = require('../../services/whatsappBot.service')
const botDocuments = require('../../services/whatsappBotDocument.service')
const { isBotModel, botModelCatalog, DEFAULT_BOT_MODEL } = require('../../lib/aiModels')
const { replyProfile, monthlyUsage } = require('../../services/whatsappBotUsage.service')
const { estimateMetaCost } = require('../../services/whatsappMetaCost.service')
const { todayString } = require('../../utils/dates')
const { getTokenBudget } = require('../../lib/tokenBudget')
const rules = require('../../services/whatsappBotRules.service')
const { findBotConfig, upsertBotConfig } = require('../../lib/whatsappScope')
const { notifyAgentBotChange } = require('../../services/whatsappBotAgentNotify.service')
const { resolveDirectUpload } = require('../../lib/directUpload')
const { requestAgentId } = require('../tasks/_shared')

// Todo es del ámbito de la ruta (req.waScope, middleware/whatsappScope.js): el
// bot de Ventas o el de un proyecto. La config es por ámbito, no por cuenta.
const scopeOf = req => ({ workspaceId: req.workspace.id, projectId: req.waScope?.projectId ?? null })

/**
 * GET /api/whatsapp/bot
 * Config del bot del ámbito (Fase 4 del plan) — siempre devuelve algo,
 * aunque nunca se haya guardado (fila inexistente = bot deshabilitado con el
 * prompt default, para que el frontend tenga un placeholder editable).
 */
async function getBotConfig(req, res, next) {
  try {
    const { workspaceId, projectId } = scopeOf(req)
    const config = await findBotConfig(workspaceId, projectId)
    res.json(config || {
      enabled: false, onlyNewConversations: false, agentWaitMins: 0, prompt: DEFAULT_PROMPT, blockedWords: [], escalationWords: [], examples: [],
      handoffMessage: DEFAULT_HANDOFF_MESSAGE, model: DEFAULT_BOT_MODEL,
      scheduleMode: 'always', schedule: [], outOfHoursMessage: null, stopOnHumanReply: false, monthlyCostCapUsd: null,
    })
  } catch (err) { next(err) }
}

const MAX_WORDS_PER_LIST = 50
const MAX_WORD_LENGTH = 100
const MAX_EXAMPLES = 20
const MAX_EXAMPLE_FIELD_LENGTH = 500

// Arrays de strings cargados a mano por el admin (blockedWords/escalationWords)
// — trim, descarta vacíos, corta longitud/cantidad para no permitir un abuso
// (ni un array gigante que infle el prompt de cada mensaje del bot).
function sanitizeWordList(input) {
  if (!Array.isArray(input)) return []
  return input
    .map(w => String(w || '').trim().slice(0, MAX_WORD_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_WORDS_PER_LIST)
}

// Ejemplos few-shot { question, answer } — mismo criterio que sanitizeWordList:
// trim, descarta pares incompletos, corta longitud/cantidad.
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
 * PUT /api/whatsapp/bot  { enabled, onlyNewConversations?, agentWaitMins?, prompt, blockedWords?, escalationWords?, examples?, handoffMessage?, model?,
 *                         scheduleMode?, schedule?, outOfHoursMessage?, stopOnHumanReply?, monthlyCostCapUsd? }
 * `model` es una clave de lib/aiModels.js BOT_MODELS. Lo agregado después de la
 * primera versión (modelo, horario, regla de retiro y tope) es opcional: si no
 * viene, queda lo que estaba (así un cliente viejo que no lo manda no lo pisa).
 * Validación del horario y del tope en services/whatsappBotRules.service.js;
 * en modo 'hours' hace falta al menos una franja.
 * Abierto a cualquier miembro del equipo comercial (ver whatsapp.routes.js,
 * salesGuard) — es un interruptor con costo operativo real (tokens de IA por
 * cada mensaje entrante mientras esté on), pero configurarlo es operativo del
 * día a día, no una credencial sensible como conectar la cuenta.
 */
async function saveBotConfig(req, res, next) {
  try {
    const { enabled, onlyNewConversations, agentWaitMins, prompt, blockedWords, escalationWords, examples, handoffMessage, model } = req.body
    const { scheduleMode, schedule, outOfHoursMessage, stopOnHumanReply, monthlyCostCapUsd } = req.body
    if (model !== undefined && !isBotModel(model)) {
      return res.status(400).json({ error: 'Modelo desconocido', code: 'INVALID_BOT_MODEL' })
    }
    const rulesData = {}
    if (scheduleMode !== undefined) {
      if (!rules.SCHEDULE_MODES.includes(scheduleMode)) return res.status(400).json({ error: 'Modo de horario inválido', code: 'INVALID_SCHEDULE' })
      rulesData.scheduleMode = scheduleMode
    }
    if (schedule !== undefined) {
      const parsed = rules.sanitizeSchedule(schedule)
      if (!parsed.ok) return res.status(400).json({ error: parsed.error, code: 'INVALID_SCHEDULE' })
      rulesData.schedule = parsed.schedule
    }
    if (rulesData.scheduleMode === 'hours') {
      const ranges = rulesData.schedule ?? (await findBotConfig(req.workspace.id, scopeOf(req).projectId, { select: { schedule: true } }))?.schedule
      if (!Array.isArray(ranges) || ranges.length === 0) {
        return res.status(400).json({ error: 'Para atender solo en horario, cargá al menos una franja', code: 'INVALID_SCHEDULE' })
      }
    }
    if (outOfHoursMessage !== undefined) rulesData.outOfHoursMessage = String(outOfHoursMessage || '').trim().slice(0, 500) || null
    if (stopOnHumanReply !== undefined) rulesData.stopOnHumanReply = Boolean(stopOnHumanReply)
    if (monthlyCostCapUsd !== undefined) {
      const cap = rules.sanitizeCostCap(monthlyCostCapUsd)
      if (!cap.ok) return res.status(400).json({ error: cap.error, code: 'INVALID_COST_CAP' })
      rulesData.monthlyCostCapUsd = cap.value
    }
    const data = {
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
    const { workspaceId, projectId } = scopeOf(req)
    // Lo de antes solo hace falta para avisar lo que cambió un agente.
    const before = requestAgentId(req) !== null
      ? await findBotConfig(workspaceId, projectId, { select: { enabled: true, model: true, monthlyCostCapUsd: true } })
      : null
    const config = await upsertBotConfig(workspaceId, projectId, data)
    if (requestAgentId(req) !== null) await notifyAgentBotChange(req, before, config)
    res.json(config)
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/bot/test  { config: {prompt, blockedWords?, escalationWords?, examples?, handoffMessage?, model?}, messages: [{role, text}] }
 * Responde también `usage` (tokens y costo de esta prueba). Sin `model` en el
 * formulario usa el guardado. Se registra como `whatsapp_bot_test`, aparte de
 * las respuestas reales.
 * Playground de prueba: corre `generateBotReply` con la config del FORMULARIO
 * (no la guardada en DB) contra una transcripción armada en el frontend, sin
 * persistir nada ni mandar nada por WhatsApp real — para poder iterar el
 * prompt/reglas antes de "Guardar". Sigue gastando tokens reales (respeta el
 * presupuesto del workspace vía createMessage/assertTokenBudget).
 */
async function testBotConfig(req, res, next) {
  try {
    const { config, messages } = req.body
    if (!config || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Falta config o messages' })
    }
    const { workspaceId, projectId } = scopeOf(req)
    const saved = await findBotConfig(workspaceId, projectId, { select: { model: true, monthlyCostCapUsd: true } })
    // Las pruebas son plata real: cuentan para el tope y se frenan al llegar.
    const cap = await rules.capStatus(saved, workspaceId, { projectId, tz: req.workspace.timezone })
    if (cap.reached) {
      return res.status(429).json({ error: `El bot llegó a su tope mensual de USD ${cap.capUsd}: subilo en "Horario y reglas" para seguir probando.`, code: 'BOT_COST_CAP_REACHED' })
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
    const history = messages.map(m => ({
      direction: m.role === 'cliente' ? 'in' : 'out',
      content: String(m.text || '').slice(0, 2000),
      senderType: m.role === 'cliente' ? 'contact' : 'bot',
    }))
    const transcript = buildTranscript(history)
    const lastClientMessage = [...history].reverse().find(m => m.direction === 'in')?.content || ''

    const result = await generateBotReply({
      workspaceId, projectId, config: safeConfig, transcript, contact: null, lastClientMessage, source: 'whatsapp_bot_test',
    })
    if (!result?.replyText) return res.status(502).json({ error: 'No se pudo generar una respuesta de prueba (revisá el presupuesto de IA del workspace).' })
    res.json(result)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code })
    next(err)
  }
}

/** GET /api/whatsapp/bot/documents — lista la base de conocimiento del bot. */
async function listBotDocuments(req, res, next) {
  try {
    res.json(await botDocuments.listDocuments(req.workspace.id, scopeOf(req).projectId))
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/bot/documents — sube un PDF/DOCX/TXT como contexto del
 * bot (multipart, campo "file" — mismo middleware `uploadFile` que /media,
 * ver whatsapp.routes.js). Extrae el texto una sola vez acá, no en cada mensaje.
 */
async function uploadBotDocument(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'Archivo requerido' })
    const doc = await botDocuments.uploadDocument({
      ...scopeOf(req),
      uploadedById: req.user.userId,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
    })
    res.status(201).json(doc)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

/**
 * POST /api/whatsapp/bot/documents/direct  { name, content? | contentBase64? | url? }
 * La misma subida sin multipart, para un agente (MCP): un tool-call manda JSON,
 * no un archivo. Los bytes se resuelven con lib/directUpload.js (una sola
 * fuente, tope y SSRF), y después pasan por las mismas validaciones del bot
 * (tipo real PDF/DOCX/TXT, tamaño y cantidad máximos).
 */
async function uploadBotDocumentDirect(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 200)
    if (!name) return res.status(400).json({ error: 'Nombre de archivo requerido (con su extensión: .pdf, .docx o .txt)' })
    const { buffer } = await resolveDirectUpload({ ...req.body, name })
    const doc = await botDocuments.uploadDocument({
      ...scopeOf(req),
      uploadedById: req.user.userId,
      buffer,
      originalName: name,
    })
    res.status(201).json(doc)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

/** DELETE /api/whatsapp/bot/documents/:id */
async function deleteBotDocument(req, res, next) {
  try {
    const doc = await botDocuments.deleteDocument(req.workspace.id, req.params.id, scopeOf(req).projectId)
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

/**
 * GET /api/whatsapp/bot/escalations — panel de calidad: últimos casos donde
 * el bot pasó una conversación a un humano (baja confianza, escalationWords
 * del cliente, o blockedWords persistentes), para revisar patrones reales y
 * ajustar prompt/reglas en base a eso.
 */
async function listBotEscalations(req, res, next) {
  try {
    res.json(await listEscalations(req.workspace.id, scopeOf(req).projectId))
  } catch (err) { next(err) }
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

function currentMonth(req) {
  return todayString(req.workspace.timezone).slice(0, 7)
}

/**
 * GET /api/whatsapp/bot/models
 * Catálogo de modelos del bot con sus precios y el costo estimado cada 1.000
 * respuestas, calculado con el promedio real de tokens de este bot (o de sus
 * pruebas, o un perfil típico si todavía no hay datos). `current` es el
 * modelo guardado.
 */
async function getBotModels(req, res, next) {
  try {
    const { workspaceId, projectId } = scopeOf(req)
    const [config, { profile, source, sampleSize }] = await Promise.all([
      findBotConfig(workspaceId, projectId, { select: { model: true } }),
      replyProfile(workspaceId, { projectId }),
    ])
    res.json({ current: config?.model || DEFAULT_BOT_MODEL, models: botModelCatalog(profile), profile: { ...profile, source, sampleSize } })
  } catch (err) { next(err) }
}

/**
 * GET /api/whatsapp/bot/usage?month=YYYY-MM
 * Consumo de IA del bot en el mes (tokens de entrada, salida y caché con su
 * costo) y la estimación de lo que cobra Meta por los mensajes del número.
 * `budget` es el tope mensual de tokens del workspace (lib/tokenBudget.js,
 * todo el workspace y no solo el bot): solo para el mes en curso, null si no.
 */
async function getBotUsage(req, res, next) {
  try {
    const thisMonth = currentMonth(req)
    const month = req.query.month || thisMonth
    if (!MONTH_RE.test(month)) return res.status(400).json({ error: 'Mes inválido (YYYY-MM)' })
    const { workspaceId, projectId } = scopeOf(req)
    const [ai, meta, budget] = await Promise.all([
      monthlyUsage(workspaceId, month, { projectId }),
      // Lo que cobra Meta por los números de ESTE ámbito (los desconectados también: el mes ya se facturó).
      estimateMetaCost(workspaceId, month, { projectId }),
      month === thisMonth ? getTokenBudget(req.workspace.id) : null,
    ])
    res.json({ month, ai, meta, budget })
  } catch (err) { next(err) }
}

module.exports = {
  getBotConfig, saveBotConfig, testBotConfig, getBotModels, getBotUsage,
  listBotDocuments, uploadBotDocument, uploadBotDocumentDirect, deleteBotDocument, listBotEscalations,
}
