const { listEscalations } = require('../../services/whatsappBot.service')
const botConfig = require('../../services/whatsappBotConfig.service')
const { actorFromReq, sendActionError } = require('./_shared')
const botDocuments = require('../../services/whatsappBotDocument.service')
const { botModelCatalog, DEFAULT_BOT_MODEL } = require('../../lib/aiModels')
const { replyProfile, monthlyUsage } = require('../../services/whatsappBotUsage.service')
const { estimateMetaCost } = require('../../services/whatsappMetaCost.service')
const { todayString } = require('../../utils/dates')
const { getTokenBudget } = require('../../lib/tokenBudget')
const { findBotConfig } = require('../../lib/whatsappScope')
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
    res.json(config || botConfig.DEFAULT_CONFIG)
  } catch (err) { next(err) }
}

/**
 * PUT /api/whatsapp/bot  { enabled, onlyNewConversations?, agentWaitMins?, prompt, blockedWords?, escalationWords?, examples?, handoffMessage?, model?,
 *                         scheduleMode?, schedule?, outOfHoursMessage?, stopOnHumanReply?, monthlyCostCapUsd? }
 * Reemplaza la config (lo que falta queda en false/null), salvo lo agregado
 * después de la primera versión (modelo, horario, regla de retiro y tope), que
 * si no viene queda como estaba. Validación y registro en
 * services/whatsappBotConfig.service.js. En Ventas lo configura el equipo
 * comercial; en un proyecto, su equipo o un admin (ver routes/whatsappScoped.js).
 */
async function saveBotConfig(req, res, next) {
  try {
    const { workspaceId, projectId } = scopeOf(req)
    const { before, config } = await botConfig.saveBotConfig({ workspaceId, projectId, body: req.body, actor: actorFromReq(req) })
    // Si lo hizo un agente, se avisa lo que cambió el gasto (prender, modelo, tope).
    if (requestAgentId(req) !== null) await notifyAgentBotChange(req, before, config)
    res.json(config)
  } catch (err) { sendActionError(res, next, err) }
}

/**
 * POST /api/whatsapp/bot/test  { config: {prompt, blockedWords?, escalationWords?, examples?, handoffMessage?, model?}, messages: [{role, text}] }
 * Playground: corre el bot con la config del FORMULARIO (no la guardada)
 * contra una conversación armada en el frontend, sin mandar nada por WhatsApp.
 * Gasta tokens reales (cuenta para el tope) y responde `usage`.
 */
async function testBotConfig(req, res, next) {
  try {
    const { workspaceId, projectId } = scopeOf(req)
    res.json(await botConfig.runBotTest({
      workspaceId, projectId, tz: req.workspace.timezone, config: req.body.config, messages: req.body.messages, actor: actorFromReq(req),
    }))
  } catch (err) {
    if (err.body) return sendActionError(res, next, err)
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
