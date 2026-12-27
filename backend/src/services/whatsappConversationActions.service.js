// Lo que se le hace a una conversación de WhatsApp (responder, tomar el control,
// devolverla al bot), separado de quién lo pide. Antes vivía en
// conversations.controller.js atado a req.user; el portal del cliente no tiene
// req.user, así que cada acción recibe un ACTOR:
//   { type: 'user',   userId }                         una persona del equipo
//   { type: 'agent',  userId, agentId, agentName }     un agente (MCP) y su dueño
//   { type: 'portal', contact }                        un contacto del portal del cliente
// Los errores se lanzan con `status` + `body` (actionError) y el que llama los
// responde tal cual. Ver "WhatsApp en el portal del cliente" en docs/claude/whatsapp.md.
const prisma = require('../lib/prisma')
const { getProvider, decryptAccount } = require('../lib/whatsappProvider')
const { emitTo } = require('../lib/socket')
const { ACTIVE_LEAD_STATUS_KEYS } = require('../lib/salesCatalog')
const { findBotConfig, isSalesScope, sendingAccountFor } = require('../lib/whatsappScope')
const { markConversationRead } = require('../lib/whatsappRead')
const { formatAgentName } = require('../lib/agentTasks')
const { stopBotOnHumanReply } = require('./whatsappBotRules.service')
const { maybeRespondWithBot } = require('./whatsappBot.service')

const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_BOT_NOTE_LENGTH = 500
const AGENT_SELECT = { select: { id: true, label: true } }

function actionError(status, body) {
  const err = new Error(body.error)
  err.status = status
  err.body = body
  err.expose = true
  return err
}

function sessionOpen(conversation) {
  return Boolean(conversation.lastInboundAt && Date.now() - conversation.lastInboundAt.getTime() <= SESSION_WINDOW_MS)
}

const isAgent = actor => actor?.type === 'agent'

// Campos de autoría del mensaje saliente según el actor.
function senderData(actor) {
  if (actor.type === 'portal') return { senderType: 'client', senderPortalContactId: actor.contact.id }
  return {
    senderType: 'user',
    senderUserId: actor.userId,
    senderAgentId: isAgent(actor) ? actor.agentId : null,
    senderAgentName: isAgent(actor) ? (actor.agentName ?? null) : null,
  }
}

/**
 * Responde con texto libre dentro de la ventana de 24hs. Vía un agente, la
 * conversación queda tomada por él (prioridad sobre el bot). Una persona del
 * equipo o el cliente desde el portal cuentan como intervención humana: marcan
 * leída la conversación y, con "retirarse cuando responde una persona", el bot
 * sale. Devuelve el mensaje creado.
 */
async function sendTextMessage({ workspaceId, projectId = null, conversation, content, actor }) {
  const text = String(content || '').trim()
  if (!text) throw actionError(400, { error: 'content es obligatorio' })
  if (!sessionOpen(conversation)) {
    throw actionError(400, {
      error: 'Pasaron más de 24hs desde el último mensaje del contacto — hace falta una plantilla aprobada para reabrir la conversación.',
      code: 'SESSION_WINDOW_EXPIRED',
    })
  }

  // Se responde por el número de la conversación (no "el del workspace").
  const { account, error } = await sendingAccountFor(conversation)
  if (error) throw actionError(error.status, error.body)

  const provider = getProvider(account.provider)
  let waMessageId
  try {
    ;({ waMessageId } = await provider.sendSessionMessage({ account: decryptAccount(account), to: conversation.phoneE164, text }))
  } catch (err) {
    // El error crudo de axios no le dice nada a nadie: el detalle real de Chakra, si vino.
    const detail = err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : err.message
    console.error('[WhatsApp] Error enviando mensaje vía', account.provider, ':', detail)
    throw actionError(502, { error: `No se pudo enviar el mensaje por WhatsApp: ${detail}`, code: 'WHATSAPP_SEND_FAILED' })
  }

  const message = await prisma.whatsappMessage.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: 'out',
      content: text,
      waMessageId: waMessageId || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      ...senderData(actor),
      status: 'sent',
    },
    include: {
      senderUser: { select: { id: true, name: true, avatar: true } },
      senderAgent: AGENT_SELECT,
      senderPortalContact: { select: { id: true, name: true, email: true } },
    },
  })

  // Ya se contestó: se cancela cualquier respuesta del bot en espera.
  await prisma.whatsappConversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: new Date(), botReplyDueAt: null,
      ...(isAgent(actor) ? { botEnabled: false, agentControlId: actor.agentId, agentControlName: message.senderAgentName, botStoppedReason: 'agent', botNote: null } : {}),
    },
  })
  // Responder es haberla visto, para todo el equipo. Un agente no: que haya
  // respondido no significa que una persona la haya leído.
  if (!isAgent(actor)) await markConversationRead(conversation.id, message.id)

  emitTo(`workspace:${workspaceId}`, 'whatsapp:message', { conversationId: conversation.id, projectId, messageId: message.id })
  if (isAgent(actor)) {
    emitTo(`workspace:${workspaceId}`, 'whatsapp:bot', { conversationId: conversation.id, projectId, botEnabled: false, agentControl: message.senderAgent, agentControlName: message.senderAgentName, botStoppedReason: 'agent', botNote: null })
  } else {
    // Con "retirarse cuando responde una persona", el bot deja la conversación.
    await stopBotOnHumanReply({ workspaceId, projectId, conversationId: conversation.id, reason: 'human_reply' })
  }

  // Entrada liviana en el timeline del lead (best-effort). Solo Ventas tiene leads.
  if (conversation.contactId && isSalesScope(projectId) && actor.type !== 'portal') {
    const lead = await prisma.lead.findFirst({
      where: { workspaceId, primaryContactId: conversation.contactId, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
      select: { id: true },
    })
    if (lead) {
      const { logLeadEvent } = require('../controllers/ventas/_shared')
      const via = isAgent(actor) ? ` (vía su agente «${formatAgentName(message.senderAgent ?? { id: actor.agentId }, message.senderAgentName)}»)` : ''
      await logLeadEvent({
        workspaceId, leadId: lead.id, userId: actor.userId, type: 'whatsapp_message',
        content: `respondió por WhatsApp${via}: "${text.slice(0, 120)}"`,
      })
    }
  }

  return message
}

/**
 * Tomar el control (`botEnabled: false`) o devolverla al bot (`true`).
 *  - Un agente que la toma la deja a su nombre; desde la app se le puede
 *    asignar a un agente propio (`assignAgentId`, ya validado por quien llama).
 *  - Devolverla es delegársela: `botDelegatedAt` = ahora, `note` para el bot y
 *    `replyNow` para que conteste ya lo pendiente (la respuesta dice `replying`).
 */
async function setConversationBot({ workspaceId, projectId = null, conversation, botEnabled, note = null, replyNow = false, actor, assignAgentId = null }) {
  const enabled = Boolean(botEnabled)
  const agentId = isAgent(actor) ? actor.agentId : (!enabled ? assignAgentId : null)
  // Vía MCP, con el nombre que declaró el agente; asignada desde la app, sin nombre.
  const agentControlName = isAgent(actor) ? (actor.agentName ?? null) : null
  const botNote = enabled ? (String(note || '').trim().slice(0, MAX_BOT_NOTE_LENGTH) || null) : null
  const updated = await prisma.whatsappConversation.update({
    where: { id: conversation.id },
    data: {
      botEnabled: enabled,
      agentControlId: !enabled && agentId ? agentId : null,
      agentControlName: !enabled && agentId ? agentControlName : null,
      botNote,
      ...(enabled
        ? { botDelegatedAt: new Date(), botStoppedReason: null }
        : { botReplyDueAt: null, botStoppedReason: agentId ? 'agent' : 'manual' }),
    },
    include: { agentControl: AGENT_SELECT },
  })

  let replying = false
  if (enabled && replyNow && !updated.isBlocked) {
    replying = await replyNowIfPending(workspaceId, projectId, updated)
  }

  const payload = {
    botEnabled: updated.botEnabled, agentControl: updated.agentControl, agentControlName: updated.agentControlName,
    botStoppedReason: updated.botStoppedReason, botNote: updated.botNote,
  }
  emitTo(`workspace:${workspaceId}`, 'whatsapp:bot', { conversationId: updated.id, projectId, ...payload })
  return { id: updated.id, ...payload, replying }
}

/**
 * "Responder ahora" al devolverle la conversación al bot: solo si el bot del
 * ámbito está prendido, el último mensaje es del contacto y la ventana de 24 h
 * sigue abierta. La respuesta se genera en segundo plano y llega por el mismo
 * evento `whatsapp:message` de siempre.
 */
async function replyNowIfPending(workspaceId, projectId, conversation) {
  if (!sessionOpen(conversation)) return false
  const [config, last, sending] = await Promise.all([
    findBotConfig(workspaceId, projectId, { select: { enabled: true } }),
    prisma.whatsappMessage.findFirst({
      where: { conversationId: conversation.id, reactionEmoji: null },
      orderBy: { id: 'desc' },
      select: { direction: true },
    }),
    sendingAccountFor(conversation),
  ])
  const account = sending.account
  if (!config?.enabled || last?.direction !== 'in' || !account) return false
  const contact = conversation.contactId && isSalesScope(projectId)
    ? await prisma.contact.findFirst({ where: { id: conversation.contactId, workspaceId } })
    : null
  setImmediate(() => {
    maybeRespondWithBot({ account, conversation, contact }).catch(err => {
      console.error('[WhatsApp Bot] Error respondiendo al devolverle la conversación:', err.message)
    })
  })
  return true
}

module.exports = { sendTextMessage, setConversationBot, actionError, sessionOpen, SESSION_WINDOW_MS, MAX_BOT_NOTE_LENGTH }
