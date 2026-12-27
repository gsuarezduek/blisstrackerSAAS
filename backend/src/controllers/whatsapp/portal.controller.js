// WhatsApp del proyecto desde el portal del cliente (Fase 6 de "WhatsApp por
// proyecto"): /api/public/client-portal/:slug/whatsapp/*. Antes corren
// clientPortalAuth y middleware/portalWhatsapp.js (req.waPortal). No hay
// req.user: las acciones van por los servicios con actor
// { type: 'portal', contact } (whatsappConversationActions / whatsappBotConfig).
//
// Qué puede el cliente:
//  - bandeja (whatsappInbox): listar, leer, responder texto dentro de la
//    ventana, tomar el control y devolvérsela al bot con una nota;
//  - bot (whatsappBot): personalidad, ejemplos, palabras, mensaje de derivación,
//    horario, documentos y el playground (con tope diario). NO el modelo, el
//    tope de gasto ni prender o pausar el bot: el consumo lo ve en lectura.
// Cada cambio del bot desde acá avisa en el chat del proyecto y queda en
// WhatsappBotConfigEvent. Ver "WhatsApp en el portal del cliente" en docs/claude/whatsapp.md.
const prisma = require('../../lib/prisma')
const { conversationScopeWhere, findBotConfig, activeAccount } = require('../../lib/whatsappScope')
const { buildTextSearchFilters } = require('../../lib/textSearch')
const { botModel, DEFAULT_BOT_MODEL } = require('../../lib/aiModels')
const { SYSTEM_TYPES, postProjectSystemMessage } = require('../../lib/chatSystemMessage')
const { sendTextMessage, setConversationBot, actionError, SESSION_WINDOW_MS } = require('../../services/whatsappConversationActions.service')
const botConfig = require('../../services/whatsappBotConfig.service')
const botDocuments = require('../../services/whatsappBotDocument.service')
const { monthlyUsage } = require('../../services/whatsappBotUsage.service')
const { workspaceTimezone } = require('../../services/whatsappBotRules.service')
const { todayString } = require('../../utils/dates')
const { sendActionError } = require('./_shared')

// Lo que el cliente puede editar del bot. El resto (prendido, modelo, tope,
// espera de agentes, retiro) lo maneja la agencia.
const PORTAL_EDITABLE_FIELDS = ['prompt', 'examples', 'blockedWords', 'escalationWords', 'handoffMessage', 'scheduleMode', 'schedule', 'outOfHoursMessage']

// Pruebas del playground desde el portal en las últimas 24 h: gastan IA real.
const PORTAL_TESTS_PER_CONTACT = 20
const PORTAL_TESTS_PER_PROJECT = 50
const DAY_MS = 24 * 60 * 60 * 1000

const FIELD_LABELS = {
  prompt: 'la personalidad', examples: 'los ejemplos', blockedWords: 'los temas que no toca',
  escalationWords: 'las palabras de derivación', handoffMessage: 'el mensaje de derivación',
  scheduleMode: 'el horario', schedule: 'el horario', outOfHoursMessage: 'el mensaje fuera de horario',
  documents: 'los documentos',
}

const mediaUrl = id => `/api/public/whatsapp-media/${id}`

function sessionExpiresAt(conversation) {
  if (!conversation.lastInboundAt) return null
  const expires = conversation.lastInboundAt.getTime() + SESSION_WINDOW_MS
  return expires > Date.now() ? new Date(expires) : null
}

// Quién la atiende, en palabras del cliente: el bot, el equipo de la agencia
// (una persona o un agente) o el cliente mismo desde el portal.
function handledBy(c) {
  if (c.botEnabled) return 'bot'
  if (c.agentControlId) return 'agency'
  return 'team'
}

async function findConversation(req) {
  const { workspaceId, projectId } = req.waPortal
  const conversation = await prisma.whatsappConversation.findFirst({
    where: { id: Number(req.params.id), ...conversationScopeWhere(workspaceId, projectId) },
  })
  if (!conversation) throw actionError(404, { error: 'Conversación no encontrada' })
  return conversation
}

function whoLabel(contact) {
  return (contact.name && contact.name.trim()) ? contact.name.trim() : contact.email
}

// Best-effort, después de responder: un aviso caído no deshace el cambio.
function announceBotChange(portal, contact, fields) {
  const labels = [...new Set(fields.map(f => FIELD_LABELS[f]).filter(Boolean))]
  if (!labels.length) return
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}`
  setImmediate(() => {
    postProjectSystemMessage(
      portal.projectId, portal.workspaceId, SYSTEM_TYPES.WHATSAPP_BOT_EDITED,
      `🤖 ${whoLabel(contact)} (cliente) cambió ${list} del bot de WhatsApp`,
    )
  })
}

/** GET .../whatsapp — qué puede hacer el contacto y el número conectado. */
async function getSummary(req, res, next) {
  try {
    const { workspaceId, projectId, contact } = req.waPortal
    const account = await activeAccount(workspaceId, projectId)
    res.json({
      canInbox: contact.whatsappInbox === true,
      canBot: contact.whatsappBot === true,
      account: account ? { displayPhoneNumber: account.displayPhoneNumber || null, status: account.status } : null,
    })
  } catch (err) { next(err) }
}

/** GET .../whatsapp/conversations?q= — la bandeja del número del proyecto. */
async function listConversations(req, res, next) {
  try {
    const { workspaceId, projectId } = req.waPortal
    const q = String(req.query.q || '').trim()
    const rows = await prisma.whatsappConversation.findMany({
      where: {
        ...conversationScopeWhere(workspaceId, projectId),
        isBlocked: false,
        ...(q ? { AND: buildTextSearchFilters(q, ['contactName', 'phoneE164', p => ({ messages: { some: { content: p } } })]) } : {}),
      },
      orderBy: [{ pinnedAt: { sort: 'desc', nulls: 'last' } }, { lastMessageAt: 'desc' }],
      take: 200,
      include: { messages: { orderBy: { id: 'desc' }, take: 1, include: { media: { select: { kind: true } } } } },
    })
    res.json(rows.map(c => {
      const last = c.messages[0] ?? null
      return {
        id: c.id,
        contactName: c.contactName,
        phoneE164: c.phoneE164,
        lastMessageAt: c.lastMessageAt,
        sessionExpiresAt: sessionExpiresAt(c),
        awaitingReply: Boolean(last && last.direction === 'in' && !last.reactionEmoji),
        botEnabled: c.botEnabled,
        handledBy: handledBy(c),
        lastMessage: last
          ? { content: last.content, direction: last.direction, createdAt: last.createdAt, mediaKind: last.media?.kind || null, reactionEmoji: last.reactionEmoji || null }
          : null,
      }
    }))
  } catch (err) { next(err) }
}

// Quién escribió cada mensaje saliente, sin datos internos (ni ids de usuario
// ni del token del agente): el nombre basta para el cliente.
function senderLabel(m) {
  if (m.direction === 'in') return null
  if (m.senderType === 'client') return m.senderPortalContact ? whoLabel(m.senderPortalContact) : 'Cliente'
  if (m.senderType === 'bot') return 'Bot'
  if (m.senderType === 'app_echo') return 'Desde el celular'
  if (m.senderType === 'system') return 'Automático'
  if (m.senderAgentId) return 'Agencia'
  return m.senderUser?.name || 'Agencia'
}

/** GET .../whatsapp/conversations/:id/messages?before= */
async function getMessages(req, res, next) {
  try {
    const conversation = await findConversation(req)
    const limit = Math.min(Number(req.query.limit) || 50, 100)
    const before = req.query.before ? Number(req.query.before) : null
    const messages = await prisma.whatsappMessage.findMany({
      where: { conversationId: conversation.id, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
      include: {
        senderUser: { select: { name: true } },
        senderPortalContact: { select: { name: true, email: true } },
        media: { select: { id: true, kind: true, mimeType: true, fileName: true } },
      },
    })
    messages.reverse()
    res.json({
      conversation: {
        id: conversation.id,
        contactName: conversation.contactName,
        phoneE164: conversation.phoneE164,
        sessionExpiresAt: sessionExpiresAt(conversation),
        botEnabled: conversation.botEnabled,
        handledBy: handledBy(conversation),
        botNote: conversation.botNote,
      },
      messages: messages.map(m => ({
        id: m.id,
        direction: m.direction,
        content: m.content,
        createdAt: m.createdAt,
        status: m.status,
        senderType: m.senderType,
        sender: senderLabel(m),
        reactionEmoji: m.reactionEmoji || null,
        media: m.media ? { kind: m.media.kind, mimeType: m.media.mimeType, fileName: m.media.fileName, url: mediaUrl(m.media.id) } : null,
      })),
      hasMore: messages.length === limit,
    })
  } catch (err) { sendActionError(res, next, err) }
}

/** POST .../whatsapp/conversations/:id/messages { content } */
async function sendMessage(req, res, next) {
  try {
    const conversation = await findConversation(req)
    const { workspaceId, projectId, actor } = req.waPortal
    const message = await sendTextMessage({ workspaceId, projectId, conversation, content: req.body?.content, actor })
    res.status(201).json({ id: message.id, direction: 'out', content: message.content, createdAt: message.createdAt, senderType: 'client', sender: whoLabel(actor.contact) })
  } catch (err) { sendActionError(res, next, err) }
}

/** PATCH .../whatsapp/conversations/:id/bot { botEnabled, note? } — tomar el control o devolvérsela al bot. */
async function setBot(req, res, next) {
  try {
    const conversation = await findConversation(req)
    const { workspaceId, projectId, actor } = req.waPortal
    const result = await setConversationBot({
      workspaceId, projectId, conversation, botEnabled: Boolean(req.body?.botEnabled), note: req.body?.note, actor,
    })
    res.json({ id: result.id, botEnabled: result.botEnabled, botNote: result.botNote, handledBy: result.botEnabled ? 'bot' : 'team' })
  } catch (err) { sendActionError(res, next, err) }
}

/** GET .../whatsapp/bot — la config que el cliente ve (lo editable + lo que maneja la agencia, en lectura). */
async function getBot(req, res, next) {
  try {
    const { workspaceId, projectId } = req.waPortal
    const config = (await findBotConfig(workspaceId, projectId)) || botConfig.DEFAULT_CONFIG
    const editable = Object.fromEntries(PORTAL_EDITABLE_FIELDS.map(k => [k, config[k] ?? botConfig.DEFAULT_CONFIG[k]]))
    res.json({
      ...editable,
      // Lo maneja la agencia: se muestra, no se edita.
      enabled: Boolean(config.enabled),
      modelName: botModel(config.model || DEFAULT_BOT_MODEL).name,
      monthlyCostCapUsd: config.monthlyCostCapUsd == null ? null : Number(config.monthlyCostCapUsd),
      editableFields: PORTAL_EDITABLE_FIELDS,
      testsPerDay: PORTAL_TESTS_PER_CONTACT,
    })
  } catch (err) { next(err) }
}

/** PUT .../whatsapp/bot — solo PORTAL_EDITABLE_FIELDS; el resto queda como está. */
async function saveBot(req, res, next) {
  try {
    const { workspaceId, projectId, actor } = req.waPortal
    const current = (await findBotConfig(workspaceId, projectId)) || botConfig.DEFAULT_CONFIG
    const body = Object.fromEntries(botConfig.CONFIG_FIELDS.map(k => [k, current[k]]))
    for (const k of PORTAL_EDITABLE_FIELDS) if (req.body?.[k] !== undefined) body[k] = req.body[k]
    const { fields } = await botConfig.saveBotConfig({ workspaceId, projectId, body, actor })
    announceBotChange(req.clientPortal, actor.contact, fields)
    return getBot(req, res, next)
  } catch (err) { sendActionError(res, next, err) }
}

/**
 * POST .../whatsapp/bot/test { messages, config? } — el playground. Prueba la
 * config guardada con los cambios del formulario encima. Tope de pruebas en
 * las últimas 24 h por contacto y por proyecto (gastan IA real).
 */
async function testBot(req, res, next) {
  try {
    const { workspaceId, projectId, contact, actor } = req.waPortal
    const since = new Date(Date.now() - DAY_MS)
    const [byContact, byProject] = await Promise.all([
      prisma.whatsappBotConfigEvent.count({ where: { portalContactId: contact.id, kind: 'test', createdAt: { gte: since } } }),
      prisma.whatsappBotConfigEvent.count({ where: { workspaceId, projectId, actorType: 'portal', kind: 'test', createdAt: { gte: since } } }),
    ])
    if (byContact >= PORTAL_TESTS_PER_CONTACT || byProject >= PORTAL_TESTS_PER_PROJECT) {
      return res.status(429).json({ error: 'Llegaste al máximo de pruebas por hoy. Podés seguir probando mañana.', code: 'PORTAL_TEST_LIMIT' })
    }
    const saved = (await findBotConfig(workspaceId, projectId)) || botConfig.DEFAULT_CONFIG
    const overrides = req.body?.config || {}
    const config = {
      prompt: saved.prompt, examples: saved.examples, blockedWords: saved.blockedWords,
      escalationWords: saved.escalationWords, handoffMessage: saved.handoffMessage,
      ...Object.fromEntries(['prompt', 'examples', 'blockedWords', 'escalationWords', 'handoffMessage'].filter(k => overrides[k] !== undefined).map(k => [k, overrides[k]])),
      // El modelo lo elige la agencia: el cliente prueba con el guardado.
      model: saved.model,
    }
    const tz = await workspaceTimezone(workspaceId)
    const result = await botConfig.runBotTest({ workspaceId, projectId, tz, config, messages: req.body?.messages, actor })
    res.json({ replyText: result.replyText, escalate: Boolean(result.escalate), reason: result.escalateReason ?? null })
  } catch (err) {
    if (err.body) return sendActionError(res, next, err)
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code })
    next(err)
  }
}

/** GET .../whatsapp/bot/documents */
async function listDocuments(req, res, next) {
  try {
    const { workspaceId, projectId } = req.waPortal
    res.json(await botDocuments.listDocuments(workspaceId, projectId))
  } catch (err) { next(err) }
}

/** POST .../whatsapp/bot/documents (multipart, campo "file") */
async function uploadDocument(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'Archivo requerido' })
    const { workspaceId, projectId, actor } = req.waPortal
    const doc = await botDocuments.uploadDocument({
      workspaceId, projectId, uploadedById: null, buffer: req.file.buffer, originalName: req.file.originalname,
    })
    await botConfig.recordBotEvent({ workspaceId, projectId, kind: 'config', actor, fields: ['documents'] })
    announceBotChange(req.clientPortal, actor.contact, ['documents'])
    res.status(201).json(doc)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

/** DELETE .../whatsapp/bot/documents/:docId */
async function deleteDocument(req, res, next) {
  try {
    const { workspaceId, projectId, actor } = req.waPortal
    const doc = await botDocuments.deleteDocument(workspaceId, req.params.docId, projectId)
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' })
    await botConfig.recordBotEvent({ workspaceId, projectId, kind: 'config', actor, fields: ['documents'] })
    announceBotChange(req.clientPortal, actor.contact, ['documents'])
    res.json({ ok: true })
  } catch (err) { next(err) }
}

/** GET .../whatsapp/bot/usage — gasto de IA del bot en el mes, en lectura. */
async function getUsage(req, res, next) {
  try {
    const { workspaceId, projectId } = req.waPortal
    const tz = await workspaceTimezone(workspaceId)
    const month = todayString(tz).slice(0, 7)
    const usage = await monthlyUsage(workspaceId, month, { projectId })
    const config = await findBotConfig(workspaceId, projectId, { select: { monthlyCostCapUsd: true } })
    res.json({
      month,
      costUsd: usage?.cost?.total ?? 0,
      replies: usage?.byService?.whatsapp_bot?.calls ?? 0,
      capUsd: config?.monthlyCostCapUsd == null ? null : Number(config.monthlyCostCapUsd),
    })
  } catch (err) { next(err) }
}

module.exports = {
  PORTAL_EDITABLE_FIELDS, PORTAL_TESTS_PER_CONTACT, PORTAL_TESTS_PER_PROJECT,
  getSummary, listConversations, getMessages, sendMessage, setBot,
  getBot, saveBot, testBot, listDocuments, uploadDocument, deleteDocument, getUsage,
}
