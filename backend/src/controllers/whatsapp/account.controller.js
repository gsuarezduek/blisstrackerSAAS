const prisma = require('../../lib/prisma')
const { encrypt } = require('../../lib/encryption')
const {
  DEFAULT_CLICK_MESSAGE, clickToChatPhone, clickToChatMessage,
} = require('../../services/whatsappAttribution.service')
const { markAppActivity } = require('../../services/whatsappAppActivity.service')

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
 * Conecta el número de WhatsApp del workspace pegando las credenciales
 * obtenidas del dashboard del BSP (hoy: Chakra) — mismo patrón que el "Token
 * de Business Manager" ya usado para Meta Ads/Instagram/Facebook, no un
 * redirect OAuth, porque el embedded signup multi-tenant de Chakra no está
 * confirmado (ver Fase 1 del plan de WhatsApp).
 */
async function connectAccount(req, res, next) {
  try {
    const { id, wabaId, phoneNumberId, displayPhoneNumber, pluginId, accessToken, webhookSecret } = req.body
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
    // Conectar por primera vez sigue buscando por phoneNumberId (evita
    // duplicar si se reenvía el mismo alta dos veces).
    const existing = id
      ? await prisma.whatsappAccount.findFirst({ where: { id: Number(id), workspaceId: req.workspace.id } })
      : await prisma.whatsappAccount.findUnique({
          where: { workspaceId_phoneNumberId: { workspaceId: req.workspace.id, phoneNumberId } },
        })
    if (id && !existing) return res.status(404).json({ error: 'Cuenta no encontrada' })
    // accessToken solo es obligatorio para conectar por primera vez — al editar
    // una cuenta ya conectada dejarlo vacío conserva el token cifrado que ya
    // había, no lo pisa con vacío.
    if (!existing && !accessToken) {
      return res.status(400).json({ error: 'accessToken es obligatorio para conectar por primera vez' })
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
            workspaceId: req.workspace.id,
            ...baseData,
            accessToken: encrypt(accessToken),
            webhookSecret: webhookSecret ? encrypt(webhookSecret) : null,
          },
        })

    res.status(201).json(publicAccount(account))
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'Ese wabaId o phoneNumberId ya está conectado en otro workspace' })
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

/** GET /api/whatsapp/account */
async function getAccount(req, res, next) {
  try {
    const account = await prisma.whatsappAccount.findFirst({ where: { workspaceId: req.workspace.id } })
    if (!account) return res.json(null)
    res.json({ ...publicAccount(account), clickToChat: await clickToChatInfo(req, account) })
  } catch (err) { next(err) }
}

/**
 * PATCH /api/whatsapp/account/click-to-chat  { phone?, message? }
 * Número y mensaje del link de seguimiento. Vacío = volver al default
 * (displayPhoneNumber de la cuenta / mensaje genérico).
 */
async function updateClickToChat(req, res, next) {
  try {
    const account = await prisma.whatsappAccount.findFirst({ where: { workspaceId: req.workspace.id } })
    if (!account) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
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
    const account = await prisma.whatsappAccount.findFirst({ where: { workspaceId: req.workspace.id } })
    if (!account) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
    const updated = await markAppActivity(account, new Date(), { detected: true, force: true })
    res.json(publicAccount(updated))
  } catch (err) { next(err) }
}

/** DELETE /api/whatsapp/account */
async function disconnectAccount(req, res, next) {
  try {
    const account = await prisma.whatsappAccount.findFirst({ where: { workspaceId: req.workspace.id } })
    if (!account) return res.status(404).json({ error: 'No hay ninguna cuenta conectada' })
    await prisma.whatsappAccount.delete({ where: { id: account.id } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { connectAccount, getAccount, disconnectAccount, updateClickToChat, markAppOpened }
