const prisma = require('../../lib/prisma')
const { getProvider, decryptAccount } = require('../../lib/whatsappProvider')
const { emitTo } = require('../../lib/socket')
const { assertActiveMember } = require('../../lib/assertActiveMember')
const { ACTIVE_LEAD_STATUS_KEYS, isValidOrigin } = require('../../lib/salesCatalog')
const { presentAttribution } = require('../../lib/whatsappAttribution')
const { attributionFromConversation } = require('../../services/whatsappAttribution.service')
const { logLeadEvent } = require('../ventas/_shared')
const objectStorage = require('../../services/objectStorage.service')
const { validateImageUpload } = require('../../lib/imageType')
const { validateMediaHeader } = require('../../lib/mediaType')
const { isDangerousMime } = require('../../lib/dangerousMime')
const { assertConversation, assertSalesScope } = require('./_shared')
const { conversationScopeWhere, findBotConfig, isSalesScope, sendingAccountFor } = require('../../lib/whatsappScope')
const { requestAgentId, requestAgentName, assertOwnAgent } = require('../tasks/_shared')
const { formatAgentName } = require('../../lib/agentTasks')
const { buildTextSearchFilters } = require('../../lib/textSearch')
const { visibleProjectWhere } = require('../../lib/projectAccess')
const { projectModuleWhere } = require('../../lib/projectModules')
const { isConversationUnread, lastUnreadableMessageIds, markConversationRead } = require('../../lib/whatsappRead')
const { clearReactions } = require('../../lib/whatsappReactions')
const { stopBotOnHumanReply } = require('../../services/whatsappBotRules.service')
const { maybeRespondWithBot } = require('../../services/whatsappBot.service')

const MESSAGE_PAGE_SIZE = 50
const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000

const AGENT_SELECT = { select: { id: true, label: true } }

// Ámbito de la ruta (middleware/whatsappScope.js): Ventas o un proyecto.
const scopeProjectId = req => req.waScope?.projectId ?? null

// Hasta cuándo se puede mandar texto libre (ventana de 24hs de Meta desde el
// último mensaje del contacto). null = nunca escribió o ya venció.
function sessionExpiresAt(conversation) {
  if (!conversation.lastInboundAt) return null
  const expires = conversation.lastInboundAt.getTime() + SESSION_WINDOW_MS
  return expires > Date.now() ? new Date(expires) : null
}


/**
 * Resuelve, para un set de contactos, el lead "más relevante" al que abrir
 * desde la conversación de WhatsApp — mismo criterio que attachWhatsappStatus
 * en ventas/_shared.js pero en la dirección inversa (contacto → lead). Por la
 * regla de negocio "1 lead activo por contacto" (assertContactAvailable) a lo
 * sumo hay un lead activo por contacto; si no hay ninguno activo, cae al más
 * reciente (útil para leads ya Ganados/Perdidos, que siguen queriendo verse).
 */
async function resolveLeadByContact(workspaceId, contactIds) {
  const map = new Map()
  if (contactIds.length === 0) return map
  const leads = await prisma.lead.findMany({
    where: { workspaceId, primaryContactId: { in: contactIds } },
    select: { id: true, primaryContactId: true, status: true, archived: true },
    orderBy: { createdAt: 'desc' },
  })
  for (const l of leads) {
    const existing = map.get(l.primaryContactId)
    const isActive = ACTIVE_LEAD_STATUS_KEYS.includes(l.status) && !l.archived
    if (!existing || (isActive && !existing.active)) {
      map.set(l.primaryContactId, { id: l.id, active: isActive })
    }
  }
  return map
}

/**
 * GET /api/whatsapp/conversations  ?q=<texto>&blocked=true
 * Lista conversaciones del workspace, más reciente primero, con el último
 * mensaje y no-leídos por usuario (mismo cálculo que listChannels del chat
 * interno: solo cuenta si hay mensajes más nuevos que el último leído).
 * Suma el nombre de la empresa del contacto vinculado y el `leadId` al que
 * saltar (si existe) — así la vista de WhatsApp puede mostrar "de qué
 * empresa/oportunidad es" y abrir el lead con un clic.
 *
 * `q` filtra por nombre/teléfono/empresa del contacto O por el contenido de
 * CUALQUIER mensaje de la conversación (no solo el último) — así una
 * búsqueda encuentra el chat aunque la palabra no esté en el nombre.
 *
 * Los chats fijados (`pinnedAt`, pin compartido — ver togglePin) van siempre
 * primero, ordenados por fecha de fijado desc; el resto sigue por actividad.
 *
 * `blocked` (ausente por default, mismo criterio que `?archived=` de Leads):
 * sin el param solo se listan las NO bloqueadas (bandeja principal); con
 * `blocked=true` se listan solo las marcadas como spam (ver toggleBlock) —
 * excluyente, no aditivo.
 *
 * `mine=true` (agentes de IA): solo las que tiene tomadas un agente — vía MCP,
 * ese mismo agente; desde la app, cualquiera de los agentes propios.
 */
async function listConversations(req, res, next) {
  try {
    // Las del ámbito, de cualquiera de sus números (también uno ya desconectado).
    res.json(await findConversationRows(req, conversationScopeWhere(req.workspace.id, scopeProjectId(req)), {
      withLeads: isSalesScope(scopeProjectId(req)),
    }))
  } catch (err) { next(err) }
}

/**
 * GET /api/whatsapp-proyectos/conversations
 * Bandeja de TODOS los proyectos: las conversaciones de los proyectos con la
 * sección prendida que la persona puede ver (privados solo para su equipo y
 * admins). Cada fila trae su proyecto. Solo para listar: una conversación se
 * abre por la ruta de su proyecto (/projects/:id/conversations/:id/...).
 */
async function listProjectsInbox(req, res, next) {
  try {
    const where = {
      workspaceId: req.workspace.id,
      account: {
        project: {
          workspaceId: req.workspace.id,
          ...projectModuleWhere('whatsapp'),
          ...visibleProjectWhere(req),
        },
      },
    }
    res.json(await findConversationRows(req, where, { withProject: true }))
  } catch (err) { next(err) }
}

// Filas de la bandeja para un `where` de ámbito (uno o todos los proyectos).
async function findConversationRows(req, scopeWhere, { withLeads = false, withProject = false } = {}) {
  const q = (req.query.q || '').trim()
  const showBlocked = req.query.blocked === 'true'
  let agentFilter = {}
  if (req.query.mine === 'true') {
    const agentId = requestAgentId(req)
    agentFilter = agentId
      ? { agentControlId: agentId }
      : { agentControl: { userId: req.user.userId, revokedAt: null } }
  }
  const conversations = await prisma.whatsappConversation.findMany({
    where: {
      ...scopeWhere,
      isBlocked: showBlocked,
      ...agentFilter,
      ...(q ? {
        AND: buildTextSearchFilters(q, [
          'contactName',
          'phoneE164',
          p => ({ contact: { name: p } }),
          p => ({ contact: { company: { name: p } } }),
          p => ({ messages: { some: { content: p } } }),
        ]),
      } : {}),
    },
    orderBy: [{ pinnedAt: { sort: 'desc', nulls: 'last' } }, { lastMessageAt: 'desc' }],
    include: {
      contact: { select: { id: true, name: true, companyId: true, company: { select: { name: true } } } },
      messages: { orderBy: { id: 'desc' }, take: 1, include: { media: { select: { kind: true } } } },
      pinnedBy: { select: { id: true, name: true } },
      agentControl: AGENT_SELECT,
      ...(withProject ? { account: { select: { project: { select: { id: true, name: true } } } } } : {}),
    },
  })

  const contactIds = [...new Set(conversations.map(c => c.contactId).filter(Boolean))]
  const [leadByContact, lastUnreadable] = await Promise.all([
    withLeads ? resolveLeadByContact(req.workspace.id, contactIds) : new Map(),
    lastUnreadableMessageIds(conversations.map(c => c.id)),
  ])

  const result = conversations.map((c) => {
    const lastMessage = c.messages[0] ?? null
    return {
      id: c.id,
      ...(withProject ? { project: c.account?.project ?? null } : {}),
      phoneE164: c.phoneE164,
      contactName: c.contactName,
      contact: c.contact,
      leadId: (c.contactId && leadByContact.get(c.contactId)?.id) || null,
      lastMessageAt: c.lastMessageAt,
      lastInboundAt: c.lastInboundAt,
      pinnedAt: c.pinnedAt,
      pinnedBy: c.pinnedBy,
      isBlocked: c.isBlocked,
      blockedAt: c.blockedAt,
      botEnabled: c.botEnabled,
      agentControl: c.agentControl,
      agentControlName: c.agentControlName,
      botStoppedReason: c.botStoppedReason,
      botNote: c.botNote,
      botInsights: c.botInsights ?? null,
      sessionExpiresAt: sessionExpiresAt(c),
      // El último mensaje es del contacto (sin contar reacciones): espera respuesta.
      awaitingReply: Boolean(lastMessage && lastMessage.direction === 'in' && !lastMessage.reactionEmoji),
      // Si el bot está esperando a que un agente la tome: cuándo respondería él.
      botReplyDueAt: c.botReplyDueAt,
      // De dónde vino el contacto (lib/whatsappAttribution.js). Sin el detalle
      // completo — está en GET .../:id/messages —, solo campaña para la lista.
      attribution: c.attributionOrigin
        ? {
            origin: c.attributionOrigin,
            source: c.attributionSource,
            manual: c.attributionManual,
            campaign: c.attributionDetail?.utmCampaign || c.attributionDetail?.headline || null,
          }
        : null,
      lastMessage: lastMessage
        ? {
            content: lastMessage.content,
            direction: lastMessage.direction,
            createdAt: lastMessage.createdAt,
            mediaKind: lastMessage.media?.kind || null,
            reactionEmoji: lastMessage.reactionEmoji || null,
          }
        : null,
      // Compartido por el equipo, mismo criterio que el número de la barra
      // lateral (lib/whatsappRead.js).
      unread: isConversationUnread(c, lastUnreadable.get(c.id)),
      markedUnread: Boolean(c.markedUnreadAt),
    }
  })

  return result
}

/**
 * GET /api/whatsapp/conversations/:id/messages
 * Paginación por cursor, mismo patrón que listMessages del chat interno
 * (chat.controller.js): `before` = id del mensaje más viejo ya cargado.
 */
async function getMessages(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const limit = Math.min(Number(req.query.limit) || MESSAGE_PAGE_SIZE, 100)
    const before = req.query.before ? Number(req.query.before) : null

    const messages = await prisma.whatsappMessage.findMany({
      where: { conversationId: conversation.id, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
      include: {
        senderUser: { select: { id: true, name: true, avatar: true } },
        senderAgent: AGENT_SELECT,
        // Sin los bytes (mediaData, fallback sin R2): el frontend sirve el
        // adjunto por su URL pública (media.id) y por MCP inflarían la respuesta.
        media: { select: { id: true, kind: true, mimeType: true, fileName: true, sizeBytes: true } },
        reactionTo: { select: { id: true, content: true, direction: true } },
      },
    })
    messages.reverse()

    // Mismo enriquecimiento que listConversations (empresa + lead al que
    // saltar) — acá para el header de la conversación abierta, no solo la lista.
    let contact = null, leadId = null
    if (conversation.contactId && isSalesScope(scopeProjectId(req))) {
      contact = await prisma.contact.findFirst({
        where: { id: conversation.contactId },
        select: { id: true, name: true, companyId: true, company: { select: { name: true } } },
      })
      const leadByContact = await resolveLeadByContact(req.workspace.id, [conversation.contactId])
      leadId = leadByContact.get(conversation.contactId)?.id || null
    }

    const agentControl = conversation.agentControlId
      ? await prisma.mcpToken.findUnique({ where: { id: conversation.agentControlId }, ...AGENT_SELECT })
      : null

    res.json({
      conversation: {
        ...conversation, contact, leadId, agentControl,
        sessionExpiresAt: sessionExpiresAt(conversation),
        attribution: presentAttribution(conversation),
      },
      messages,
      hasMore: messages.length === limit,
    })
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/conversations/:id/messages
 * Guardrail mínimo de la ventana de 24hs (plantillas completas = Fase 5 del
 * plan): sin mensaje entrante reciente, WhatsApp rechaza el texto libre.
 *
 * Vía MCP (agente IA): el mensaje queda firmado con `senderAgentId` y la
 * conversación pasa a estar tomada por ese agente (`botEnabled:false` +
 * `agentControlId`) — el agente tiene prioridad sobre el bot, que deja de
 * responder ahí (si estaba generando una respuesta, su re-chequeo previo al
 * envío lo frena). No marca leída la conversación para el dueño: que el
 * agente haya respondido no significa que la persona la haya visto.
 */
async function sendMessage(req, res, next) {
  try {
    const { content } = req.body
    if (!content?.trim()) return res.status(400).json({ error: 'content es obligatorio' })

    const conversation = await assertConversation(req)
    if (!conversation.lastInboundAt || Date.now() - conversation.lastInboundAt.getTime() > SESSION_WINDOW_MS) {
      return res.status(400).json({
        error: 'Pasaron más de 24hs desde el último mensaje del contacto — hace falta una plantilla aprobada para reabrir la conversación.',
        code: 'SESSION_WINDOW_EXPIRED',
      })
    }

    // Se responde por el número de la conversación (no "el del workspace").
    const { account, error } = await sendingAccountFor(conversation)
    if (error) return res.status(error.status).json(error.body)

    const provider = getProvider(account.provider)
    const decrypted = decryptAccount(account)
    let waMessageId
    try {
      ;({ waMessageId } = await provider.sendSessionMessage({ account: decrypted, to: conversation.phoneE164, text: content.trim() }))
    } catch (err) {
      // El error crudo de axios ("Request failed with status code 404") no le
      // dice nada al usuario — exponemos el detalle real que devuelve Chakra
      // (si vino) para poder diagnosticar sin tener que ir a los logs.
      const detail = err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : err.message
      console.error('[WhatsApp] Error enviando mensaje vía', account.provider, ':', detail)
      return res.status(502).json({ error: `No se pudo enviar el mensaje por WhatsApp: ${detail}`, code: 'WHATSAPP_SEND_FAILED' })
    }

    const agentId = requestAgentId(req)
    const message = await prisma.whatsappMessage.create({
      data: {
        workspaceId: req.workspace.id,
        conversationId: conversation.id,
        direction: 'out',
        content: content.trim(),
        waMessageId: waMessageId || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        senderType: 'user',
        senderUserId: req.user.userId,
        senderAgentId: agentId,
        senderAgentName: requestAgentName(req),
        status: 'sent',
      },
      include: { senderUser: { select: { id: true, name: true, avatar: true } }, senderAgent: AGENT_SELECT },
    })

    // Ya se contestó: se cancela cualquier respuesta del bot en espera.
    await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: new Date(), botReplyDueAt: null,
        ...(agentId ? { botEnabled: false, agentControlId: agentId, agentControlName: message.senderAgentName, botStoppedReason: 'agent', botNote: null } : {}),
      },
    })
    // Responder es haberla visto, para todo el equipo. Un agente no: que el
    // agente haya respondido no significa que una persona la haya leído.
    if (!agentId) await markConversationRead(conversation.id, message.id)

    const projectId = scopeProjectId(req)
    emitTo(`workspace:${req.workspace.id}`, 'whatsapp:message', { conversationId: conversation.id, projectId, messageId: message.id })
    if (agentId) {
      emitTo(`workspace:${req.workspace.id}`, 'whatsapp:bot', { conversationId: conversation.id, projectId, botEnabled: false, agentControl: message.senderAgent, agentControlName: message.senderAgentName, botStoppedReason: 'agent', botNote: null })
    } else {
      // Con "retirarse cuando responde una persona", el bot deja la conversación.
      await stopBotOnHumanReply({ workspaceId: req.workspace.id, projectId, conversationId: conversation.id, reason: 'human_reply' })
    }

    // Entrada liviana en el timeline del lead (best-effort, ver notifyInboundMessage
    // en whatsapp.webhook.js — misma idea, dirección "out"). Solo Ventas tiene leads.
    if (conversation.contactId && isSalesScope(projectId)) {
      const lead = await prisma.lead.findFirst({
        where: { workspaceId: req.workspace.id, primaryContactId: conversation.contactId, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
        select: { id: true },
      })
      if (lead) {
        const via = agentId ? ` (vía su agente «${formatAgentName(message.senderAgent ?? { id: agentId }, message.senderAgentName)}»)` : ''
        await logLeadEvent({
          workspaceId: req.workspace.id, leadId: lead.id, userId: req.user.userId, type: 'whatsapp_message',
          content: `respondió por WhatsApp${via}: "${content.trim().slice(0, 120)}"`,
        })
      }
    }

    res.status(201).json(message)
  } catch (err) { next(err) }
}

// Meta no entrega una reacción a un mensaje de más de 30 días.
const REACTION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

// Un solo emoji (con sus modificadores: tono de piel, ZWJ, banderas). No es un
// parser de grafemas: alcanza con que sea corto, sin espacios y con algo
// pictográfico, para no mandarle a WhatsApp texto disfrazado de reacción.
function isValidReactionEmoji(emoji) {
  return typeof emoji === 'string'
    && emoji.length > 0 && emoji.length <= 32
    && !/\s/.test(emoji)
    && !/[\p{L}\p{N}]/u.test(emoji.replace(/[#*0-9]\uFE0F?\u20E3/gu, ''))
    && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(emoji)
}

/**
 * POST /api/whatsapp/conversations/:id/messages/:messageId/reaction  { emoji }
 * Reacciona a un mensaje con un emoji, a nombre del número del negocio — como
 * en WhatsApp, nuestro lado tiene UNA reacción por mensaje (la comparte todo el
 * equipo y la app nativa del número, ver lib/whatsappReactions.js): la nueva
 * reemplaza a la anterior y `emoji` vacío/null la saca.
 *
 * Es un mensaje libre para Meta: mismo guardrail de 24hs que sendMessage, y no
 * se aceptan mensajes de más de 30 días (Meta no los entrega). No toma la
 * conversación ni cancela la respuesta en espera del bot: una reacción no es
 * una respuesta. Sí la marca leída: reaccionar es haber visto el mensaje.
 */
async function reactToMessage(req, res, next) {
  try {
    const raw = req.body?.emoji
    const emoji = typeof raw === 'string' ? raw.trim() : ''
    if (emoji && !isValidReactionEmoji(emoji)) return res.status(400).json({ error: 'La reacción tiene que ser un emoji' })

    const conversation = await assertConversation(req)
    const target = await prisma.whatsappMessage.findFirst({
      where: { id: Number(req.params.messageId), conversationId: conversation.id, workspaceId: req.workspace.id },
      select: { id: true, waMessageId: true, reactionEmoji: true, createdAt: true },
    })
    if (!target) return res.status(404).json({ error: 'Mensaje no encontrado' })
    if (target.reactionEmoji) return res.status(400).json({ error: 'No se puede reaccionar a una reacción' })
    // Mensajes que no llegaron a tener id de WhatsApp (el BSP no lo devolvió):
    // no hay a qué apuntar la reacción.
    if (!target.waMessageId || target.waMessageId.startsWith('local-')) {
      return res.status(400).json({ error: 'Este mensaje no se puede reaccionar' })
    }
    if (Date.now() - target.createdAt.getTime() > REACTION_MAX_AGE_MS) {
      return res.status(400).json({ error: 'WhatsApp no permite reaccionar a mensajes de más de 30 días', code: 'REACTION_TOO_OLD' })
    }

    const current = await prisma.whatsappMessage.findFirst({
      where: { workspaceId: req.workspace.id, reactionToId: target.id, direction: 'out', reactionEmoji: { not: null } },
      orderBy: { id: 'desc' },
      select: { id: true, reactionEmoji: true },
    })
    // Nada que cambiar: no se le manda a WhatsApp una reacción repetida.
    if (!emoji && !current) return res.json({ reaction: null, removedIds: [] })
    if (emoji && current?.reactionEmoji === emoji) return res.json({ reaction: current, removedIds: [] })

    if (!conversation.lastInboundAt || Date.now() - conversation.lastInboundAt.getTime() > SESSION_WINDOW_MS) {
      return res.status(400).json({
        error: 'Pasaron más de 24hs desde el último mensaje del contacto — WhatsApp no deja reaccionar hasta que vuelva a escribir.',
        code: 'SESSION_WINDOW_EXPIRED',
      })
    }

    // Se responde por el número de la conversación (no "el del workspace").
    const { account, error } = await sendingAccountFor(conversation)
    if (error) return res.status(error.status).json(error.body)

    const provider = getProvider(account.provider)
    let waMessageId
    try {
      ;({ waMessageId } = await provider.sendReaction({
        account: decryptAccount(account), to: conversation.phoneE164, waMessageId: target.waMessageId, emoji,
      }))
    } catch (err) {
      const detail = err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : err.message
      console.error('[WhatsApp] Error enviando reacción vía', account.provider, ':', detail)
      return res.status(502).json({ error: `No se pudo enviar la reacción por WhatsApp: ${detail}`, code: 'WHATSAPP_SEND_FAILED' })
    }

    let reaction = null
    if (emoji) {
      reaction = await prisma.whatsappMessage.create({
        data: {
          workspaceId: req.workspace.id,
          conversationId: conversation.id,
          direction: 'out',
          content: null,
          waMessageId: waMessageId || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          senderType: 'user',
          senderUserId: req.user.userId,
          senderAgentId: requestAgentId(req),
          senderAgentName: requestAgentName(req),
          status: 'sent',
          reactionEmoji: emoji,
          reactionToId: target.id,
        },
        include: {
          senderUser: { select: { id: true, name: true, avatar: true } },
          senderAgent: AGENT_SELECT,
          reactionTo: { select: { id: true, content: true, direction: true } },
        },
      })
      await prisma.whatsappConversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } })
      emitTo(`workspace:${req.workspace.id}`, 'whatsapp:message', { conversationId: conversation.id, projectId: scopeProjectId(req), messageId: reaction.id })
    }
    const removedIds = await clearReactions({
      workspaceId: req.workspace.id, projectId: scopeProjectId(req), conversationId: conversation.id, targetId: target.id, direction: 'out', keepId: reaction?.id ?? null,
    })

    if (!requestAgentId(req)) await markConversationRead(conversation.id, reaction?.id ?? null)

    res.status(emoji ? 201 : 200).json({ reaction, removedIds })
  } catch (err) { next(err) }
}

function resolveMediaKind(mimetype) {
  if (mimetype.startsWith('image/')) return 'image'
  if (mimetype.startsWith('audio/')) return 'audio'
  if (mimetype.startsWith('video/')) return 'video'
  return 'document' // WhatsApp acepta bastante variedad de documentos (pdf, doc, xls, etc.)
}

/**
 * POST /api/whatsapp/conversations/:id/media — multipart, campo `file` +
 * `caption?` opcional (Fase 3 del plan). Sube el archivo a Meta vía el
 * provider (para poder referenciarlo en el mensaje) Y a R2/DB (nuestra propia
 * copia — el mediaId de Meta no sirve para servirlo de vuelta), y lo manda.
 * Mismo guardrail de ventana de 24hs que sendMessage; se duplica la
 * validación de cuenta/pluginId en vez de extraerla a un helper para no tocar
 * sendMessage (ya probado en producción) — ver nota de estilo del repo.
 *
 * Límite MVP: 16MB (cubre imagen/audio/video reales de WhatsApp); documentos
 * grandes (WhatsApp permite hasta 100MB) no están soportados por este
 * endpoint todavía — ver límite de multer en whatsapp.routes.js.
 */
async function sendMedia(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'Adjuntá un archivo' })
    const caption = (req.body.caption || '').trim() || null

    const conversation = await assertConversation(req)
    if (!conversation.lastInboundAt || Date.now() - conversation.lastInboundAt.getTime() > SESSION_WINDOW_MS) {
      return res.status(400).json({
        error: 'Pasaron más de 24hs desde el último mensaje del contacto — hace falta una plantilla aprobada para reabrir la conversación.',
        code: 'SESSION_WINDOW_EXPIRED',
      })
    }

    // Se responde por el número de la conversación (no "el del workspace").
    const { account, error } = await sendingAccountFor(conversation)
    if (error) return res.status(error.status).json(error.body)

    const kind = resolveMediaKind(req.file.mimetype)
    let mimeType = req.file.mimetype
    // Igual que Contenido (contentAssets.controller.js): esto SÍ es un upload
    // directo de un usuario nuestro, así que valida magic bytes en serio
    // (a diferencia de whatsappMedia.service.js, que es lo que ya entregó Meta).
    if (kind === 'image') {
      const check = validateImageUpload(req.file.buffer, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
      if (!check.ok) return res.status(400).json({ error: check.error })
      mimeType = check.mimeType
    } else if (kind === 'video') {
      const check = validateMediaHeader(req.file.buffer, 'video', ['video/mp4', 'video/quicktime', 'video/webm'])
      if (!check.ok) return res.status(400).json({ error: check.error })
      mimeType = check.mimeType
    } else if (isDangerousMime(mimeType)) {
      // document/audio no se validan por magic bytes, pero este archivo también
      // queda guardado en WhatsappMedia y se sirve same-origin sin auth desde
      // whatsappMediaPublic.controller.js — un tipo HTML/SVG ahí es XSS.
      return res.status(400).json({ error: 'Este tipo de archivo no está permitido.' })
    }

    const provider = getProvider(account.provider)
    const decrypted = decryptAccount(account)

    let waMessageId
    try {
      const { publicMediaUrl } = await provider.uploadMedia({ account: decrypted, buffer: req.file.buffer, mimeType, fileName: req.file.originalname })
      if (!publicMediaUrl) throw new Error('Chakra no devolvió una URL pública del archivo subido')
      ;({ waMessageId } = await provider.sendMediaMessage({
        account: decrypted, to: conversation.phoneE164, mediaUrl: publicMediaUrl, kind, caption, fileName: req.file.originalname,
      }))
    } catch (err) {
      const detail = err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : err.message
      console.error('[WhatsApp] Error enviando adjunto vía', account.provider, ':', detail)
      return res.status(502).json({ error: `No se pudo enviar el adjunto por WhatsApp: ${detail}`, code: 'WHATSAPP_SEND_FAILED' })
    }

    const stored = objectStorage.isConfigured()
      ? await (async () => {
          const { key, size } = await objectStorage.putObject(req.file.buffer, mimeType, { prefix: `whatsapp/${req.workspace.id}` })
          return { objectKey: key, mediaData: null, sizeBytes: size }
        })()
      : { objectKey: null, mediaData: req.file.buffer, sizeBytes: req.file.buffer.length }

    const message = await prisma.whatsappMessage.create({
      data: {
        workspaceId: req.workspace.id,
        conversationId: conversation.id,
        direction: 'out',
        content: caption,
        waMessageId: waMessageId || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        senderType: 'user',
        senderUserId: req.user.userId,
        status: 'sent',
        media: {
          create: {
            workspaceId: req.workspace.id,
            kind,
            mimeType,
            fileName: req.file.originalname || null,
            ...stored,
          },
        },
      },
      include: { senderUser: { select: { id: true, name: true, avatar: true } }, media: true },
    })

    await prisma.whatsappConversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date(), botReplyDueAt: null } })
    await markConversationRead(conversation.id, message.id)

    const projectId = scopeProjectId(req)
    emitTo(`workspace:${req.workspace.id}`, 'whatsapp:message', { conversationId: conversation.id, projectId, messageId: message.id })
    await stopBotOnHumanReply({ workspaceId: req.workspace.id, projectId, conversationId: conversation.id, reason: 'human_reply' })

    if (conversation.contactId && isSalesScope(projectId)) {
      const lead = await prisma.lead.findFirst({
        where: { workspaceId: req.workspace.id, primaryContactId: conversation.contactId, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
        select: { id: true },
      })
      if (lead) {
        await logLeadEvent({
          workspaceId: req.workspace.id, leadId: lead.id, userId: req.user.userId, type: 'whatsapp_message',
          content: `envió un adjunto por WhatsApp${caption ? `: "${caption.slice(0, 120)}"` : ''}`,
        })
      }
    }

    res.status(201).json(message)
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/conversations/:id/contact  { contactId }
 * Vincula manualmente la conversación a un Contact existente — cubre lo que
 * el matching automático por teléfono (findMatchingContact, en
 * whatsapp.webhook.js) no resuelve solo: el contacto se cargó/corrigió
 * después de que la conversación ya existía, y ese matching solo se
 * recalcula cuando llega un mensaje entrante nuevo, no al editar el contacto.
 */
async function linkContact(req, res, next) {
  try {
    assertSalesScope(req) // los contactos son del CRM
    const conversation = await assertConversation(req)
    const { contactId } = req.body
    if (!contactId) return res.status(400).json({ error: 'contactId es obligatorio' })

    const contact = await prisma.contact.findFirst({ where: { id: Number(contactId), workspaceId: req.workspace.id } })
    if (!contact) return res.status(404).json({ error: 'Contacto no encontrado' })

    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: { contactId: contact.id },
      include: { contact: { select: { id: true, name: true, companyId: true } } },
    })
    res.json(updated)
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/conversations/:id/contact  { name, title?, email?, companyId?, newCompany?, createLead? }
 * Crea un Contact nuevo a partir de una conversación sin vincular y lo
 * asocia — mismo patrón empresa existente/nueva que createLead
 * (leads.controller.js). El teléfono del contacto sale de la propia
 * conversación (phoneE164), no se vuelve a pedir.
 *
 * `createLead: true` (opcional, checkbox en el frontend) además crea un Lead
 * con ese contacto como principal — sin esto, Contact/Company quedan "sueltos"
 * (WhatsApp los vincula pero no generan ninguna oportunidad en el Pipeline).
 * Mismos defaults que un alta manual sin datos comerciales: status inicial
 * 'prospecto', origin 'whatsapp', responsable = quien vincula la conversación.
 */
async function createContactFromConversation(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    assertSalesScope(req) // contactos, empresas y leads son del CRM
    const conversation = await assertConversation(req)
    const { name, title, email, companyId, newCompany, createLead } = req.body
    if (!name || !name.trim()) return res.status(400).json({ error: 'El nombre del contacto es requerido' })

    let resolvedCompanyId = companyId ? Number(companyId) : null
    if (!resolvedCompanyId && !newCompany?.name?.trim()) {
      return res.status(400).json({ error: 'Empresa requerida' })
    }
    if (resolvedCompanyId) {
      const c = await prisma.company.findFirst({ where: { id: resolvedCompanyId, workspaceId }, select: { id: true } })
      if (!c) return res.status(404).json({ error: 'Empresa no encontrada' })
    }

    const { contact, lead } = await prisma.$transaction(async (tx) => {
      if (!resolvedCompanyId) {
        const company = await tx.company.create({ data: { workspaceId, name: newCompany.name.trim() } })
        resolvedCompanyId = company.id
      }
      const contact = await tx.contact.create({
        data: {
          workspaceId,
          companyId: resolvedCompanyId,
          name: name.trim(),
          title: title?.trim() || null,
          email: email?.trim() || null,
          phone: conversation.phoneE164,
        },
      })

      let lead = null
      if (createLead) {
        // El origen sale de la atribución de la conversación (anuncio de Meta,
        // link de seguimiento…) con su detalle; sin atribución, 'whatsapp' como siempre.
        const attribution = attributionFromConversation(conversation)
        lead = await tx.lead.create({
          data: {
            workspaceId,
            companyId: resolvedCompanyId,
            primaryContactId: contact.id,
            ownerId: userId,
            status: 'prospecto',
            origin: attribution?.origin || 'whatsapp',
            ...(attribution?.originDetail ? { originDetail: attribution.originDetail } : {}),
            createdById: userId,
          },
        })
      }
      return { contact, lead }
    })

    if (lead) await logLeadEvent({ workspaceId, leadId: lead.id, userId, type: 'lead_created', content: 'creó el lead' })

    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: { contactId: contact.id },
      include: { contact: { select: { id: true, name: true, companyId: true } } },
    })
    res.status(201).json({ ...updated, leadId: lead?.id ?? null })
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/conversations/:id/assign  { userId }
 * Reasigna el responsable de una conversación puntual (Fase 2 del plan) —
 * cualquier miembro activo del equipo comercial, no solo admin/owner, mismo
 * criterio que changeOwner de un Lead. `userId: null` desasigna (vuelve al
 * default implícito del lead.ownerId, resuelto en el frontend).
 */
async function assignConversation(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const { userId } = req.body
    const newAssigneeId = userId != null ? Number(userId) : null
    if (newAssigneeId != null && !(await assertActiveMember(newAssigneeId, req.workspace.id))) {
      return res.status(400).json({ error: 'El responsable no es un miembro activo del workspace' })
    }
    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: { assignedToId: newAssigneeId },
      include: { assignedTo: { select: { id: true, name: true, avatar: true } } },
    })
    res.json(updated)
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/conversations/:id/read
 * Leído COMPARTIDO: abrirla la marca vista para todo el equipo (y le saca la
 * marca manual de "no leída"). Avisa por socket para que la lista y el número
 * de la barra lateral de los demás se actualicen sin esperar el polling.
 */
async function markRead(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const last = await prisma.whatsappMessage.findFirst({ where: { conversationId: conversation.id }, orderBy: { id: 'desc' }, select: { id: true } })
    await markConversationRead(conversation.id, last?.id ?? null)
    emitTo(`workspace:${req.workspace.id}`, 'whatsapp:read', { conversationId: conversation.id, projectId: scopeProjectId(req), unread: false })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/conversations/:id/unread
 * "Marcar como no leído", como en WhatsApp: queda no leída para todo el equipo
 * aunque no haya mensajes nuevos, hasta que alguien la vuelva a abrir.
 */
async function markUnread(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    await prisma.whatsappConversation.update({ where: { id: conversation.id }, data: { markedUnreadAt: new Date() } })
    emitTo(`workspace:${req.workspace.id}`, 'whatsapp:read', { conversationId: conversation.id, projectId: scopeProjectId(req), unread: true })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

const MAX_BOT_NOTE_LENGTH = 500

/**
 * PATCH /api/whatsapp/conversations/:id/bot  { botEnabled, agentId?, botNote?, replyNow? }
 * "Tomar el control" / "Devolver al bot" de una conversación puntual —
 * cualquier miembro del equipo comercial (mismo criterio que assignConversation),
 * no requiere ser admin: es una acción operativa del día a día, no una
 * configuración del workspace.
 *
 * Quién la atiende queda en `agentControlId`:
 *  - Vía MCP, tomar el control la deja a nombre de ESE agente.
 *  - Desde la app, `{ botEnabled:false, agentId }` se la asigna a uno de los
 *    agentes propios (assertOwnAgent: nadie le asigna trabajo al agente de
 *    otra persona) — el agente la encuentra con `?mine=true`.
 *  - Cualquier otro cambio (una persona la toma, o se devuelve al bot) limpia
 *    la marca.
 * Apagar el bot cancela además su respuesta en espera (`botReplyDueAt`) y
 * deja el motivo en `botStoppedReason` ('manual' o 'agent').
 *
 * Devolverla al bot (`botEnabled: true`) es delegársela:
 *  - `botDelegatedAt` = ahora: los mensajes humanos anteriores ya no lo frenan
 *    por `onlyNewConversations` (lo vio quien se la devolvió).
 *  - `botNote`: indicación para el bot en esta conversación (hasta 500
 *    caracteres); cada delegación la reemplaza, y se borra cuando el bot sale.
 *  - `replyNow`: si el último mensaje es del contacto y la ventana de 24 h
 *    sigue abierta, el bot responde en el momento (aunque esté fuera de
 *    horario: lo pidió una persona). La respuesta dice `replying`.
 */
async function toggleConversationBot(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const botEnabled = Boolean(req.body.botEnabled)
    let agentId = requestAgentId(req)
    // Vía MCP, con el nombre que declaró el agente; asignada desde la app, sin nombre
    // (la persona elige el token, no uno de los agentes que lo comparten).
    const agentControlName = agentId ? requestAgentName(req) : null
    if (!agentId && !botEnabled && req.body.agentId != null) {
      agentId = await assertOwnAgent(req.body.agentId, req.user.userId, req.workspace.id)
    }
    const botNote = botEnabled ? (String(req.body.botNote || '').trim().slice(0, MAX_BOT_NOTE_LENGTH) || null) : null
    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: {
        botEnabled,
        agentControlId: !botEnabled && agentId ? agentId : null,
        agentControlName: !botEnabled && agentId ? agentControlName : null,
        botNote,
        ...(botEnabled
          ? { botDelegatedAt: new Date(), botStoppedReason: null }
          : { botReplyDueAt: null, botStoppedReason: agentId ? 'agent' : 'manual' }),
      },
      include: { agentControl: AGENT_SELECT },
    })

    let replying = false
    if (botEnabled && req.body.replyNow && !updated.isBlocked) {
      replying = await replyNowIfPending(req.workspace.id, scopeProjectId(req), updated)
    }

    const payload = {
      botEnabled: updated.botEnabled, agentControl: updated.agentControl, agentControlName: updated.agentControlName,
      botStoppedReason: updated.botStoppedReason, botNote: updated.botNote,
    }
    emitTo(`workspace:${req.workspace.id}`, 'whatsapp:bot', { conversationId: updated.id, projectId: scopeProjectId(req), ...payload })
    res.json({ id: updated.id, ...payload, replying })
  } catch (err) { next(err) }
}

/**
 * "Responder ahora" al devolverle la conversación al bot: solo si el bot del
 * workspace está prendido, el último mensaje es del contacto y la ventana de
 * 24 h sigue abierta. La respuesta se genera en segundo plano (tarda unos
 * segundos) y llega por el mismo evento `whatsapp:message` de siempre.
 */
async function replyNowIfPending(workspaceId, projectId, conversation) {
  const sessionOpen = conversation.lastInboundAt && Date.now() - conversation.lastInboundAt.getTime() <= SESSION_WINDOW_MS
  if (!sessionOpen) return false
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

/**
 * PATCH /api/whatsapp/conversations/:id/pin  { pinned }
 * Pin compartido — cualquier miembro con acceso a Ventas puede fijar/desfijar
 * (mismo criterio de acceso que el resto del módulo, ver salesGuard); afecta
 * lo que ve todo el equipo, no es una preferencia personal. Un chat fijado
 * queda siempre arriba de la lista (listConversations ordena por pinnedAt).
 */
async function togglePin(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const pinned = Boolean(req.body.pinned)
    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: pinned
        ? { pinnedAt: new Date(), pinnedById: req.user.userId }
        : { pinnedAt: null, pinnedById: null },
      include: { pinnedBy: { select: { id: true, name: true } } },
    })
    res.json({ id: updated.id, pinnedAt: updated.pinnedAt, pinnedBy: updated.pinnedBy })
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/conversations/:id/block  { blocked }
 * Marcar/desmarcar una conversación como spam — mismo criterio de acceso que
 * pin/bot (cualquier miembro con acceso a Ventas, no solo admin/owner): es una
 * acción operativa del día a día del equipo comercial, no una configuración
 * del workspace.
 *
 * Al bloquear se fuerza `botEnabled: false` — así el bot deja de responder de
 * inmediato (mismo campo que ya chequea `maybeRespondWithBot`), sin necesitar
 * un segundo toggle. Al desbloquear NO se reactiva el bot solo — queda en
 * false hasta que alguien lo devuelva a mano con el toggle existente
 * (WhatsappBotToggle), mismo criterio que "tomar el control" manual: volver a
 * confiar en el bot es una decisión aparte de sacar la conversación de spam.
 *
 * La conversación bloqueada sale de la bandeja principal (ver `?blocked=`
 * en listConversations) pero no se borra ni se le borran los mensajes — sigue
 * disponible en la vista de spam para revisar o desbloquear.
 */
async function toggleBlock(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const blocked = Boolean(req.body.blocked)
    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: blocked
        ? { isBlocked: true, blockedAt: new Date(), blockedById: req.user.userId, botEnabled: false, agentControlId: null, agentControlName: null, botReplyDueAt: null, botStoppedReason: 'blocked', botNote: null }
        : { isBlocked: false, blockedAt: null, blockedById: null },
      include: { blockedBy: { select: { id: true, name: true } } },
    })
    res.json({ id: updated.id, isBlocked: updated.isBlocked, blockedAt: updated.blockedAt, blockedBy: updated.blockedBy, botEnabled: updated.botEnabled })
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/conversations/:id/attribution  { origin }
 * Corrige a mano el origen (key de LEAD_ORIGINS, o null = sin origen). Queda
 * `attributionManual`: el webhook ya no lo recalcula. El detalle (campaña,
 * anuncio, página) se conserva — es lo que se registró, aunque el canal se
 * reclasifique. No toca el lead: su origen se corrige desde la ficha del lead.
 */
async function updateAttribution(req, res, next) {
  try {
    const conversation = await assertConversation(req)
    const origin = req.body.origin || null
    if (!isValidOrigin(origin)) return res.status(400).json({ error: 'Origen inválido' })
    const updated = await prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: { attributionOrigin: origin, attributionManual: true, attributedAt: new Date() },
    })
    res.json({ id: updated.id, attribution: presentAttribution(updated) })
  } catch (err) { next(err) }
}

module.exports = {
  updateAttribution,
  listConversations, listProjectsInbox, getMessages, sendMessage, sendMedia, reactToMessage, linkContact,
  createContactFromConversation, assignConversation, markRead, markUnread, toggleConversationBot, togglePin, toggleBlock,
}
