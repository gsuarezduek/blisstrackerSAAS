const prisma = require('../lib/prisma')
const { getProvider, decryptAccount } = require('../lib/whatsappProvider')
const { emitTo } = require('../lib/socket')
const { ACTIVE_LEAD_STATUS_KEYS } = require('../lib/salesCatalog')
const { logLeadEvent } = require('../controllers/ventas/_shared')
const { restartFromMessage } = require('../services/proposalFollowup.service')
const { downloadInboundMedia } = require('../services/whatsappMedia.service')
const { handleInboundForBot } = require('../services/whatsappBot.service')
const { stopBotOnHumanReply } = require('../services/whatsappBotRules.service')
const { notifyWhatsappConversation } = require('../services/whatsappNotify.service')
const { normalizePhone } = require('../lib/phone')
const { markWebhookAlive, markBadSignature, handleAccountUpdate } = require('../services/whatsappWebhookHealth.service')
const { markAppActivity } = require('../services/whatsappAppActivity.service')
const { attributeInboundMessage } = require('../services/whatsappAttribution.service')
const { clearReactions } = require('../lib/whatsappReactions')
const { DISCONNECTED, isSalesScope } = require('../lib/whatsappScope')

/**
 * Matchea contra un Contact existente. `Contact.phone` ya se normaliza al
 * guardarse (contacts.controller.js / leads.controller.js, mismo formato
 * "+<dígitos>" que `phoneE164`) — primero se intenta un match EXACTO, rápido
 * e inequívoco cuando el contacto se cargó con código de país. Si no matchea
 * (típicamente porque se tipeó el número sin código de país, algo que no se
 * puede inferir de forma confiable), cae a la heurística de los últimos 8
 * dígitos como red de contención — sigue sin ser 100% preciso, pero cubre el
 * caso común sin arriesgar falsos positivos del match exacto.
 */
async function findMatchingContact(workspaceId, phoneE164) {
  const exact = await prisma.contact.findFirst({ where: { workspaceId, phone: phoneE164 } })
  if (exact) return exact

  const last8 = phoneE164.replace(/\D/g, '').slice(-8)
  if (!last8) return null
  return prisma.contact.findFirst({ where: { workspaceId, phone: { contains: last8 } } })
}

/**
 * El contacto (direction 'in') o nuestro número desde la app nativa ('out')
 * sacó una reacción que había puesto: llega como una reacción con emoji vacío.
 * No genera fila ni aviso, solo saca la anterior de ese lado del hilo (ver
 * lib/whatsappReactions.js). Sin mensaje reaccionado en nuestro historial no
 * hay nada que sacar.
 */
async function removeReaction(account, event, direction) {
  if (!event.reactionToWaMessageId) return
  const target = await prisma.whatsappMessage.findFirst({
    where: { waMessageId: event.reactionToWaMessageId, workspaceId: account.workspaceId },
    select: { id: true, conversationId: true },
  })
  if (!target) return
  await clearReactions({ workspaceId: account.workspaceId, projectId: account.projectId ?? null, conversationId: target.conversationId, targetId: target.id, direction })
}

async function handleInboundMessage(account, event) {
  if (!event.waMessageId || !event.from) return

  const isReaction = event.type === 'reaction'
  // Sacar una reacción que había puesto (emoji vacío): se borra la que tenía,
  // sin fila nueva ni notificación.
  if (isReaction && !event.reactionEmoji) return removeReaction(account, event, 'in')

  // Dedup: Meta/Chakra reintentan el webhook agresivamente si no hay 200 rápido.
  const existing = await prisma.whatsappMessage.findUnique({ where: { waMessageId: event.waMessageId } })
  if (existing) return

  const phoneE164 = normalizePhone(event.from)
  if (!phoneE164) return

  // Los contactos son del CRM: solo el número de Ventas los vincula.
  const contact = isSalesScope(account.projectId) ? await findMatchingContact(account.workspaceId, phoneE164) : null
  const now = new Date()

  // ¿Es el primer mensaje de esta conversación? Decide la atribución del origen
  // (una conversación nueva sin señal queda "directo_desconocido"; una vieja no).
  // La conversación es de ESTE número (cada número del workspace tiene las suyas).
  const previous = await prisma.whatsappConversation.findUnique({
    where: { accountId_phoneE164: { accountId: account.id, phoneE164 } },
    select: { id: true },
  })

  const conversation = await prisma.whatsappConversation.upsert({
    where: { accountId_phoneE164: { accountId: account.id, phoneE164 } },
    update: {
      lastMessageAt: now,
      lastInboundAt: now,
      ...(contact ? { contactId: contact.id } : {}),
      ...(event.contactName ? { contactName: event.contactName } : {}),
    },
    create: {
      workspaceId: account.workspaceId,
      accountId: account.id,
      phoneE164,
      contactName: event.contactName || null,
      contactId: contact?.id ?? null,
      lastMessageAt: now,
      lastInboundAt: now,
    },
  })

  // A qué mensaje nuestro reaccionó, si lo tenemos guardado (puede no
  // resolver si quedó fuera de nuestro historial) — solo aplica a reacciones.
  const reactionTarget = isReaction && event.reactionToWaMessageId
    ? await prisma.whatsappMessage.findFirst({
        where: { waMessageId: event.reactionToWaMessageId, workspaceId: account.workspaceId },
        select: { id: true },
      })
    : null

  // El findUnique de arriba no alcanza solo: dos entregas del mismo mensaje que
  // llegan juntas pasan las dos el chequeo, y la segunda choca acá con el @unique
  // de waMessageId. Esa es justamente la entrega duplicada: se descarta en silencio.
  let message
  try {
    message = await prisma.whatsappMessage.create({
      data: {
        workspaceId: account.workspaceId,
        conversationId: conversation.id,
        direction: 'in',
        // Para media, `text` viene null y el caption (si vino) es lo que se
        // muestra como contenido del mensaje — mismo campo que un texto plano.
        // Para una reacción, content queda null (no es texto real, ver campos
        // reactionEmoji/reactionToId más abajo).
        content: isReaction ? null : (event.mediaId ? (event.mediaCaption || null) : event.text),
        waMessageId: event.waMessageId,
        senderType: 'contact',
        status: 'delivered',
        ...(isReaction ? { reactionEmoji: event.reactionEmoji, reactionToId: reactionTarget?.id ?? null } : {}),
      },
      include: { media: true, reactionTo: { select: { id: true, content: true, direction: true } } },
    })
  } catch (err) {
    if (err.code === 'P2002') return
    throw err
  }

  // Origen de la conversación: referral de un anuncio de Meta o el "(ref: XXXXX)"
  // del link de seguimiento (services/whatsappAttribution.service.js). Una
  // reacción no trae ninguna de las dos señales.
  if (!isReaction) {
    await attributeInboundMessage({ workspaceId: account.workspaceId, conversation, isNew: !previous, event })
  }

  // Adjunto (Fase 3 del plan) — best-effort: si falla la descarga, el mensaje
  // ya está guardado (con su caption si tenía), solo queda sin el archivo.
  // No aplica a reacciones (nunca traen mediaId).
  if (!isReaction && event.mediaId) {
    const media = await downloadInboundMedia({
      account, mediaId: event.mediaId, kind: event.type, mimeType: event.mediaMimeType,
    })
    if (media) {
      await prisma.whatsappMedia.create({
        data: {
          workspaceId: account.workspaceId,
          messageId: message.id,
          fileName: event.mediaFileName || null,
          ...media,
        },
      })
    }
  }

  // Solo ids: la sala es de todo el workspace y los chats de WhatsApp son de Ventas
  // o de un proyecto (`projectId`, para que cada pantalla descarte lo ajeno).
  // Quien tiene el chat abierto pide los mensajes nuevos por HTTP, que valida el
  // acceso (ver docs/claude/chat.md, "Qué viaja por el socket").
  emitTo(`workspace:${account.workspaceId}`, 'whatsapp:message', { conversationId: conversation.id, projectId: account.projectId ?? null, messageId: message.id })

  // Una reacción nueva del contacto reemplaza la que tenía sobre ese mensaje.
  if (isReaction && reactionTarget) {
    await clearReactions({ workspaceId: account.workspaceId, projectId: account.projectId ?? null, conversationId: conversation.id, targetId: reactionTarget.id, direction: 'in', keepId: message.id })
  }

  // Conversación marcada como spam (ver toggleBlock en conversations.controller.js):
  // el mensaje se sigue guardando como evidencia, pero no genera ruido — ni
  // notificación al lead ni respuesta del bot. `botEnabled` ya queda en false
  // al bloquear (maybeRespondWithBot lo respeta solo), pero el chequeo acá es
  // explícito para no depender de que nadie haya tocado ese campo después.
  if (conversation.isBlocked) return

  await notifyInboundMessage({ workspaceId: account.workspaceId, projectId: account.projectId ?? null, contact, conversation, event })

  // Bot (Fase 4 del plan) — una reacción no es una consulta que responder
  // (generaría respuestas raras tipo "¡gracias por tu 👍!" sin que el
  // cliente haya pedido nada), así que no dispara al bot. Fire-and-forget: la
  // llamada a Claude tarda segundos y no debe demorar el 200 al webhook
  // (Meta/Chakra reintenta agresivamente si tarda). maybeRespondWithBot ya
  // maneja sus propios errores. handleInboundForBot decide si responde ya o si
  // espera a que un agente de IA tome la conversación (agentWaitMins).
  if (!isReaction) {
    setImmediate(() => {
      handleInboundForBot({ account, conversation, contact }).catch(err => {
        console.error('[WhatsApp Bot] Error inesperado:', err.message)
      })
    })
  }
}

/**
 * Avisa del mensaje entrante y, si el contacto es el principal de un lead activo,
 * deja una entrada liviana en su timeline (LeadActivity — el timeline apunta, el
 * panel de WhatsApp del lead muestra el contenido completo). Como un contacto es
 * principal de a lo sumo 1 lead activo (ver assertContactAvailable en
 * controllers/ventas/_shared.js), la búsqueda no es ambigua.
 *
 * El aviso de la campana ya NO depende del lead: un chat sin lead (el caso típico
 * de lo que atiende el bot) avisa a todo el equipo de Ventas — ver
 * services/whatsappNotify.service.js. Una reacción solo le avisa al responsable,
 * si lo hay: no deja el chat "no leído" (lib/whatsappRead.js), así que no
 * justifica avisarle a todos. Best-effort: nunca debe romper el procesamiento
 * del mensaje entrante.
 */
async function notifyInboundMessage({ workspaceId, projectId = null, contact, conversation, event }) {
  try {
    // En un proyecto no hay contacto del CRM (ni lead): el aviso va a su equipo.
    const lead = contact && isSalesScope(projectId)
      ? await prisma.lead.findFirst({
          where: { workspaceId, primaryContactId: contact.id, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
          select: { id: true, ownerId: true },
        })
      : null

    const contactLabel = contact?.name || event.contactName || conversation.contactName || conversation.phoneE164
    const isReaction = event.type === 'reaction'

    if (lead) {
      const logContent = isReaction
        ? `registró una reacción de ${contactLabel} por WhatsApp: ${event.reactionEmoji}`
        : `registró un mensaje de WhatsApp de ${contactLabel}: "${(event.text || '[mensaje]').slice(0, 120)}"`
      // userId: null → el timeline lo muestra con prefijo "Sistema" (nadie del
      // equipo actuó acá), por eso el texto sigue en minúscula como el resto de
      // los eventos ("Sistema registró...", igual que "Fulano creó el lead").
      await logLeadEvent({
        workspaceId, leadId: lead.id, userId: null, type: 'whatsapp_message',
        content: logContent,
      })
    }

    // Sin actorId: quien escribió es el contacto (no un User) — mismo criterio
    // que CONTENT_APPROVED, mensaje autocontenido con el nombre incluido.
    const message = isReaction
      ? `${contactLabel} reaccionó con ${event.reactionEmoji} a tu mensaje por WhatsApp`
      : `${contactLabel} te escribió por WhatsApp: "${(event.text || event.mediaCaption || '[mensaje]').slice(0, 120)}"`
    await notifyWhatsappConversation({ workspaceId, projectId, conversation, lead, message, ownerOnly: isReaction })

    // Escribió el cliente: el seguimiento de la propuesta, si había uno, cuenta de
    // nuevo desde hoy. Una reacción no.
    if (lead && !isReaction) await restartFromMessage({ workspaceId, leadId: lead.id })
  } catch (err) {
    console.error('[WhatsApp Webhook] Error notificando el mensaje:', err.message)
  }
}

/**
 * Coexistence: alguien del equipo mandó un mensaje a mano desde la app de
 * WhatsApp Business (o WhatsApp Web) del número conectado, no vía BlissTracker
 * — sin esto, ese mensaje nunca llegaba al webhook y no aparecía acá (ver
 * smb_message_echoes en chakra.js). A diferencia de un mensaje entrante,
 * `event.to` es el CONTACTO (el negocio es quien manda). No dispara
 * notifyInboundMessage (nadie del equipo necesita que le avisen de algo que el
 * propio equipo mandó) ni al bot (no es un mensaje que requiera respuesta).
 */
async function handleOutboundEcho(account, event) {
  // Un eco prueba que alguien usó la app del celular: aleja el corte de Meta por
  // inactivity (~14 días) y marca el número como Coexistence si no lo estaba.
  // Va primero porque también vale un eco que después se ignora (edit/revoke).
  await markAppActivity(account, new Date(), { detected: true })

  if (!event.waMessageId || !event.to) return
  // "revoke"/"edit" (el remitente borró o editó un mensaje ya ecoado) — no
  // soportado en v1, se ignora en silencio; el mensaje original queda como está.
  if (event.type === 'revoke' || event.type === 'edit') return

  const isReaction = event.type === 'reaction'
  // Sacar una reacción que había puesto (emoji vacío): igual que en
  // handleInboundMessage, del lado nuestro.
  if (isReaction && !event.reactionEmoji) return removeReaction(account, event, 'out')

  const existing = await prisma.whatsappMessage.findUnique({ where: { waMessageId: event.waMessageId } })
  if (existing) return

  const phoneE164 = normalizePhone(event.to)
  if (!phoneE164) return

  const contact = isSalesScope(account.projectId) ? await findMatchingContact(account.workspaceId, phoneE164) : null
  const now = new Date()

  const conversation = await prisma.whatsappConversation.upsert({
    where: { accountId_phoneE164: { accountId: account.id, phoneE164 } },
    update: {
      lastMessageAt: now,
      ...(contact ? { contactId: contact.id } : {}),
    },
    create: {
      workspaceId: account.workspaceId,
      accountId: account.id,
      phoneE164,
      contactId: contact?.id ?? null,
      lastMessageAt: now,
    },
  })

  // Alguien del equipo reaccionó, desde la app nativa, a un mensaje ENTRANTE
  // del cliente — a diferencia de handleInboundMessage, acá el mensaje
  // reaccionado suele ser `direction: 'in'`, pero se busca sin filtrar por
  // dirección: también puede reaccionar a algo que mandamos nosotros.
  const reactionTarget = isReaction && event.reactionToWaMessageId
    ? await prisma.whatsappMessage.findFirst({
        where: { waMessageId: event.reactionToWaMessageId, workspaceId: account.workspaceId },
        select: { id: true },
      })
    : null

  const message = await prisma.whatsappMessage.create({
    data: {
      workspaceId: account.workspaceId,
      conversationId: conversation.id,
      direction: 'out',
      content: isReaction ? null : (event.mediaId ? (event.mediaCaption || null) : event.text),
      waMessageId: event.waMessageId,
      senderType: 'app_echo', // ninguno de nuestros usuarios — Meta no dice qué persona lo mandó desde la app
      status: 'sent',
      ...(isReaction ? { reactionEmoji: event.reactionEmoji, reactionToId: reactionTarget?.id ?? null } : {}),
    },
    include: { media: true, reactionTo: { select: { id: true, content: true, direction: true } } },
  })

  // Mismo mecanismo de descarga que un adjunto entrante (downloadInboundMedia
  // solo baja bytes por mediaId contra la API de Meta — el nombre es histórico,
  // funciona igual sin importar la dirección del mensaje). No aplica a
  // reacciones (nunca traen mediaId).
  if (!isReaction && event.mediaId) {
    const media = await downloadInboundMedia({
      account, mediaId: event.mediaId, kind: event.type, mimeType: event.mediaMimeType,
    })
    if (media) {
      await prisma.whatsappMedia.create({
        data: {
          workspaceId: account.workspaceId,
          messageId: message.id,
          fileName: event.mediaFileName || null,
          ...media,
        },
      })
    }
  }

  emitTo(`workspace:${account.workspaceId}`, 'whatsapp:message', { conversationId: conversation.id, projectId: account.projectId ?? null, messageId: message.id })

  // Alguien respondió desde el celular: con "retirarse cuando responde una
  // persona", el bot deja la conversación. Una reacción no es una respuesta.
  if (!isReaction) await stopBotOnHumanReply({ workspaceId: account.workspaceId, projectId: account.projectId ?? null, conversationId: conversation.id, reason: 'app_echo' })

  // Nuestro número tiene una sola reacción por mensaje: la de la app reemplaza
  // a la que se haya puesto desde BlissTracker, y al revés.
  if (isReaction && reactionTarget) {
    await clearReactions({ workspaceId: account.workspaceId, projectId: account.projectId ?? null, conversationId: conversation.id, targetId: reactionTarget.id, direction: 'out', keepId: message.id })
  }
}

async function handleStatusUpdate(account, event) {
  if (!event.waMessageId || !event.status) return
  const STATUS_MAP = { delivered: 'delivered', read: 'read', failed: 'failed' }
  const status = STATUS_MAP[event.status]
  if (!status) return

  const updated = await prisma.whatsappMessage.updateMany({
    where: { waMessageId: event.waMessageId, workspaceId: account.workspaceId },
    data: { status },
  })
  if (updated.count) {
    emitTo(`workspace:${account.workspaceId}`, 'whatsapp:status', { waMessageId: event.waMessageId, projectId: account.projectId ?? null, status })
  }
}

/**
 * Las cuentas conectadas a las que puede ir un evento: primero por el número que
 * lo recibió (`metadata.phone_number_id`, ver chakra.js); si no viene —el
 * formato propio de Chakra, los avisos de la cuenta— o no matchea ninguna (un
 * phoneNumberId cargado mal al conectar), por el WABA. Un número desconectado a
 * mano no recibe nada: lo que llegue para él se ignora.
 */
async function resolveWebhookAccounts(event) {
  const connected = { status: { not: DISCONNECTED } }
  if (event.phoneNumberId) {
    const byPhone = await prisma.whatsappAccount.findMany({ where: { phoneNumberId: String(event.phoneNumberId), ...connected } })
    if (byPhone.length > 0) return byPhone
  }
  if (!event.wabaId) return []
  return prisma.whatsappAccount.findMany({ where: { wabaId: event.wabaId, ...connected } })
}

/**
 * Firma X-Chakra-Signature-256 contra el Webhook Secret de cada candidata.
 * Confirmado contra un webhook real el 2026-08-23 (modo pass-through): la "HMAC
 * Verification Secret" matchea igual que en el formato propio de Chakra. Una
 * cuenta con secret solo acepta el evento con firma válida. Una cuenta VIEJA sin
 * secret (antes era opcional; hoy conectar un número lo exige,
 * account.controller.js) se sigue aceptando sin verificar para no romperla —
 * pero si alguna candidata verificó con su secret, se usan solo esas.
 */
function verifySignatures(chakra, rawBody, signature, candidates) {
  const signed = [], unsigned = [], rejected = []
  for (const account of candidates) {
    const secret = decryptAccount(account).webhookSecret
    if (!secret) unsigned.push(account)
    else if (chakra.verifyWebhookSignature(rawBody, signature, secret)) signed.push(account)
    else rejected.push(account)
  }
  if (signed.length > 0) return { verified: signed, rejected }
  if (unsigned.length > 0) {
    console.warn('[WhatsApp Webhook] Cuenta sin Webhook Secret configurado — no se puede verificar la firma del evento entrante.')
  }
  return { verified: unsigned, rejected }
}

/**
 * POST /api/whatsapp/webhook/chakra
 * Recibe eventos de Chakra. Requiere cuerpo RAW (no JSON parseado) para poder
 * verificar la firma — montado en app.js ANTES de express.json(), mismo
 * patrón que el webhook de Stripe.
 *
 * Solo hay un adaptador hoy (chakra) — si se suma otro BSP más adelante, cada
 * uno tiene su propia ruta/verificación de firma (no hay forma genérica de
 * "adivinar" el proveedor a partir del payload crudo antes de parsearlo).
 */
async function handleChakraWebhook(req, res) {
  let payload
  try {
    payload = JSON.parse(req.body.toString('utf8'))
  } catch {
    return res.status(400).json({ error: 'JSON inválido' })
  }

  try {
    const chakra = getProvider('chakra')
    const event = chakra.parseInboundEvent(payload)
    if (!event) {
      // Diagnóstico temporal: el shape exacto del payload de Chakra no está 100%
      // confirmado contra una cuenta real (ver chakra.js) — loguear el payload
      // crudo acá es la forma más rápida de confirmarlo/corregirlo contra datos
      // reales en vez de seguir adivinando contra documentación parcial.
      console.warn('[WhatsApp Webhook] Evento no reconocido, payload crudo:', JSON.stringify(payload).slice(0, 2000))
      return res.json({ received: true })
    }

    // El webhook llega sin ningún contexto de sesión (ni JWT ni workspace): la
    // cuenta se resuelve por el número que recibió el evento, con el WABA de
    // respaldo (ver resolveWebhookAccounts).
    const candidates = await resolveWebhookAccounts(event)
    if (candidates.length === 0) {
      console.warn('[WhatsApp Webhook] Evento sin cuenta conectada:', event.phoneNumberId || '(sin phone_number_id)', event.wabaId || '(sin wabaId)')
      return res.json({ received: true }) // 200 igual — reintentar no va a resolver una cuenta que no existe
    }

    const rawBody = req.body.toString('utf8')
    const { verified, rejected } = verifySignatures(chakra, rawBody, req.headers['x-chakra-signature-256'], candidates)
    if (verified.length === 0) {
      console.warn('[WhatsApp Webhook] Firma inválida — evento rechazado. Header recibido:', req.headers['x-chakra-signature-256'] || '(ninguno)')
      for (const account of rejected) await markBadSignature(account)
      return res.status(401).json({ error: 'Firma inválida' })
    }

    // Aviso de Meta sobre la cuenta (account_update): llega por WABA, así que
    // aplica a todos sus números conectados.
    if (event.kind === 'account_update') {
      for (const account of verified) {
        const outcome = await handleAccountUpdate(account, event)
        // Reconectar un número con Coexistence pasa por la app del celular.
        if (outcome === 'reconnected') await markAppActivity(account)
      }
      return res.json({ received: true })
    }

    // Un mensaje es de un solo número. Si el evento no dice cuál y el WABA
    // tiene varios, no hay forma segura de elegir: se descarta con aviso.
    if (verified.length > 1) {
      console.warn('[WhatsApp Webhook] Evento ambiguo: el WABA', event.wabaId, 'tiene', verified.length, 'números conectados y el evento no trae phone_number_id — descartado.')
      return res.json({ received: true })
    }
    const account = verified[0]

    // Cualquier evento válido (mensaje, eco o confirmación de entrega, incluso uno
    // que después se ignora) prueba que el webhook anda — ver
    // services/whatsappWebhookHealth.service.js. Antes de procesarlo, así un error
    // más abajo no se lee como "no llegó nada".
    await markWebhookAlive(account, new Date(), { kind: event.kind })

    if (event.kind === 'message') {
      await handleInboundMessage(account, event)
    } else if (event.kind === 'status') {
      await handleStatusUpdate(account, event)
    } else if (event.kind === 'message_echo') {
      await handleOutboundEcho(account, event)
    }

    res.json({ received: true })
  } catch (err) {
    console.error('[WhatsApp Webhook] Error procesando evento:', err)
    res.json({ received: true }) // siempre 200 — evita reintentos agresivos del BSP
  }
}

module.exports = { handleChakraWebhook }
