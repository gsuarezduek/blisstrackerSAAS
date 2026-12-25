const prisma = require('../../lib/prisma')
const { encrypt } = require('../../lib/encryption')
const {
  DEFAULT_CLICK_MESSAGE, clickToChatPhone, clickToChatMessage,
} = require('../../services/whatsappAttribution.service')
const { markAppActivity } = require('../../services/whatsappAppActivity.service')
const { DISCONNECTED, isSalesScope } = require('../../lib/whatsappScope')

function publicAccount(account) {
  if (!account) return null
  // Nunca devolver accessToken/webhookSecret al frontend — mismo criterio que
  // ProjectIntegration (nunca expone el token, solo estado/metadata).
  const { accessToken, webhookSecret, ...rest } = account
  return { ...rest, hasAccessToken: Boolean(accessToken), hasWebhookSecret: Boolean(webhookSecret) }
}

/**
 * Coexistence (services/whatsappAppActivity.service.js): el número también se usa
 * desde la app de WhatsApp Business del celular. Se prende solo con el primer eco;
 * esto es para marcarlo (o desmarcarlo) a mano al conectar o editar. Prenderlo
 * cuenta como uso de la app: se acaba de configurar.
 */
function coexistenceData(existing, value) {
  if (value === undefined) return {}
  const on = Boolean(value)
  if (on && existing?.coexistence) return {}
  if (!on) return { coexistence: false, appReminderStage: 0 }
  return { coexistence: true, lastAppActivityAt: new Date(), appReminderStage: 0 }
}

/**
 * POST /api/whatsapp/account
 * Conecta el número del ámbito (req.waScope: Ventas o un proyecto) pegando las
 * credenciales del dashboard del BSP (hoy: Chakra) — mismo patrón que el "Token
 * de Business Manager" ya usado para Meta Ads/Instagram/Facebook, no un
 * redirect OAuth, porque el embedded signup multi-tenant de Chakra no está
 * confirmado (ver Fase 1 del plan de WhatsApp).
 *
 * Un solo número activo por ámbito: con otro conectado, 409 (hay que
 * desconectarlo primero). Volver a conectar el MISMO número (estaba
 * desconectado) reusa su fila y sus conversaciones; uno distinto es una cuenta
 * nueva, con las suyas. Un número nuevo exige el Webhook Secret: sin él, el
 * webhook no puede verificar la firma de lo que llega.
 */
async function connectAccount(req, res, next) {
  try {
    const { id, wabaId, phoneNumberId, displayPhoneNumber, pluginId, accessToken, webhookSecret } = req.body
    const { workspaceId, projectId } = req.waScope
    // pluginId es obligatorio para poder enviar mensajes: el endpoint de envío
    // de Chakra lo requiere como parte de la URL (ver lib/whatsappProvider/chakra.js
    // messagesUrl), confirmado contra su documentación real — sin esto se puede
    // conectar y recibir, pero no responder.
    if (!phoneNumberId || !pluginId) {
      return res.status(400).json({ error: 'phoneNumberId y pluginId son obligatorios' })
    }

    // Editar (viene `id`) identifica la fila por su PK, no por phoneNumberId —
    // así se puede corregir un phoneNumberId cargado mal (ej. el número en
    // formato legible en vez del ID técnico) sin crear una fila duplicada.
    // Conectar sin `id` busca por phoneNumberId (evita duplicar si se reenvía
    // el mismo alta dos veces, y reconecta un número que se había desconectado).
    const existing = id
      ? await prisma.whatsappAccount.findFirst({ where: { id: Number(id), workspaceId, projectId } })
      : await prisma.whatsappAccount.findUnique({
          where: { workspaceId_phoneNumberId: { workspaceId, phoneNumberId } },
        })
    if (id && !existing) return res.status(404).json({ error: 'Cuenta no encontrada' })
    if (existing && existing.projectId !== projectId) {
      return res.status(409).json({
        error: isSalesScope(existing.projectId)
          ? 'Ese número es el de Ventas en este workspace.'
          : 'Ese número ya es el WhatsApp de un proyecto en este workspace.',
        code: 'WHATSAPP_NUMBER_IN_OTHER_SCOPE',
      })
    }

    const active = req.waScope.account
    if (active && active.id !== existing?.id) {
      return res.status(409).json({
        error: 'Ya hay un número conectado. Desconectalo antes de conectar otro.',
        code: 'WHATSAPP_ALREADY_CONNECTED',
      })
    }

    // El mismo número no puede estar activo en dos workspaces: el webhook no
    // sabría a cuál mandar sus mensajes.
    const elsewhere = await prisma.whatsappAccount.findFirst({
      where: { phoneNumberId, status: { not: DISCONNECTED }, ...(existing ? { id: { not: existing.id } } : {}) },
      select: { id: true },
    })
    if (elsewhere) return res.status(409).json({ error: 'Ese número ya está conectado en otro workspace' })

    // accessToken solo es obligatorio para conectar por primera vez — al editar
    // una cuenta ya conectada dejarlo vacío conserva el token cifrado que ya
    // había, no lo pisa con vacío. Lo mismo el Webhook Secret, que además es
    // obligatorio al conectar (o reconectar) un número que no lo tiene: las
    // cuentas viejas sin secret se siguen aceptando sin firma (whatsapp.webhook.js).
    if (!existing && !accessToken) {
      return res.status(400).json({ error: 'accessToken es obligatorio para conectar por primera vez' })
    }
    const connecting = !existing || existing.status === DISCONNECTED
    if (connecting && !webhookSecret && !existing?.webhookSecret) {
      return res.status(400).json({
        error: 'El Webhook Secret es obligatorio para conectar un número: sin él no se puede verificar que los mensajes vengan de Chakra.',
        code: 'WHATSAPP_WEBHOOK_SECRET_REQUIRED',
      })
    }

    const baseData = {
      wabaId: wabaId || null,
      phoneNumberId,
      displayPhoneNumber: displayPhoneNumber || null,
      pluginId,
      status: 'active',
      connectedById: req.user.userId,
      connectedAt: new Date(),
      ...coexistenceData(existing, req.body.coexistence),
    }

    const account = existing
      ? await prisma.whatsappAccount.update({
          where: { id: existing.id },
          data: {
            ...baseData,
            ...(accessToken ? { accessToken: encrypt(accessToken) } : {}),
            ...(webhookSecret ? { webhookSecret: encrypt(webhookSecret) } : {}),
          },
        })
      : await prisma.whatsappAccount.create({
          data: {
            workspaceId,
            projectId,
            ...baseData,
            accessToken: encrypt(accessToken),
            webhookSecret: encrypt(webhookSecret),
          },
        })

    res.status(201).json(publicAccount(account))
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'Ese número ya está conectado en este workspace' })
    }
    next(err)
  }
}

/**
 * Link de seguimiento + snippet del workspace (atribución del origen, ver
 * services/whatsappAttribution.service.js). `phone` null = no hay número al
 * que redirigir (ni configurado ni displayPhoneNumber): el link da 404.
 */
async function clickToChatInfo(req, account) {
  const base = (process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
  const url = `${base}/api/public/wa/${req.workspace.slug}`
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const [clicks30d, conversations30d] = await Promise.all([
    prisma.whatsappClick.count({ where: { workspaceId: req.workspace.id, createdAt: { gte: since } } }),
    prisma.whatsappConversation.count({
      where: { workspaceId: req.workspace.id, attributionSource: 'click', attributedAt: { gte: since } },
    }),
  ])
  return {
    url,
    snippetUrl: `${url}/snippet.js`,
    phone: clickToChatPhone(account),
    customPhone: account.clickToChatPhone || null,
    message: clickToChatMessage(account),
    customMessage: account.clickToChatMessage || null,
    defaultMessage: DEFAULT_CLICK_MESSAGE,
    clicks30d,
    conversations30d,
  }
}

/**
 * GET /api/whatsapp/account — el número activo del ámbito (null si no hay). El
 * link de seguimiento es de Ventas: un proyecto no lo tiene (todavía).
 */
async function getAccount(req, res, next) {
  try {
    const account = req.waScope.account
    if (!account) return res.json(null)
    const sales = isSalesScope(req.waScope.projectId)
    const clickToChat = sales ? await clickToChatInfo(req, account) : null
    // Proyecto: ¿llegó alguna vez un eco del celular? Sin ecos (el WABA no tiene
    // suscripto smb_message_echoes) la regla "el bot se retira cuando responde una
    // persona" no se entera de lo que el equipo del cliente responde desde la app.
    const extra = sales ? {} : {
      hasReceivedEcho: Boolean(await prisma.whatsappMessage.findFirst({
        where: { senderType: 'app_echo', conversation: { accountId: account.id } },
        select: { id: true },
      })),
    }
    res.json({ ...publicAccount(account), clickToChat, ...extra })
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/account/click-to-chat  { phone?, message? }
 * Número y mensaje del link de seguimiento. Vacío = volver al default
 * (displayPhoneNumber de la cuenta / mensaje genérico).
 */
async function updateClickToChat(req, res, next) {
  try {
    const account = req.waScope.account
    if (!account || !isSalesScope(req.waScope.projectId)) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
    const data = {}
    if (req.body.phone !== undefined) {
      const digits = String(req.body.phone || '').replace(/\D/g, '')
      if (digits && (digits.length < 8 || digits.length > 15)) {
        return res.status(400).json({ error: 'El número tiene que tener código de país y entre 8 y 15 dígitos' })
      }
      data.clickToChatPhone = digits || null
    }
    if (req.body.message !== undefined) {
      const message = String(req.body.message || '').trim()
      if (message.length > 500) return res.status(400).json({ error: 'El mensaje puede tener hasta 500 caracteres' })
      data.clickToChatMessage = message || null
    }
    const updated = await prisma.whatsappAccount.update({ where: { id: account.id }, data })
    res.json({ ...publicAccount(updated), clickToChat: await clickToChatInfo(req, updated) })
  } catch (err) { next(err) }
}

/**
 * POST /api/whatsapp/account/app-opened
 * "Ya abrí la app": quien tiene el celular abrió la app de WhatsApp Business sin
 * mandar nada (BlissTracker no lo puede ver solo). Reinicia la cuenta de días del
 * recordatorio y apaga los avisos que ya salieron. Cualquiera con acceso a Ventas:
 * el celular no tiene por qué estar en manos de un admin.
 */
async function markAppOpened(req, res, next) {
  try {
    const account = req.waScope.account
    if (!account) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
    const updated = await markAppActivity(account, new Date(), { detected: true, force: true })
    res.json(publicAccount(updated))
  } catch (err) { next(err) }
}

/**
 * DELETE /api/whatsapp/account
 * Desconexión SUAVE: la cuenta pasa a `status: 'disconnected'` y se queda con
 * sus conversaciones y mensajes (antes se borraba y se iban en cascada). El
 * webhook deja de procesar lo que llegue para ese número, no se le puede
 * responder y las respuestas del bot que estaban agendadas se cancelan. Volver a
 * conectar el mismo número la reactiva.
 */
async function disconnectAccount(req, res, next) {
  try {
    const account = req.waScope.account
    if (!account) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
    await prisma.$transaction([
      prisma.whatsappAccount.update({ where: { id: account.id }, data: { status: DISCONNECTED } }),
      prisma.whatsappConversation.updateMany({ where: { accountId: account.id, botReplyDueAt: { not: null } }, data: { botReplyDueAt: null } }),
    ])
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { connectAccount, getAccount, disconnectAccount, updateClickToChat, markAppOpened }
