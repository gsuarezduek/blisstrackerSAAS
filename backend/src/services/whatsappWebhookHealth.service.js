const prisma = require('../lib/prisma')
const { DISCONNECTED, scopeRecipientIds, isScopeActive } = require('../lib/whatsappScope')
const { emitTo } = require('../lib/socket')
const { isDisconnectEvent, isReconnectEvent, disconnectReasonKey, describeDisconnect } = require('../lib/whatsappDisconnect')

// Salud del webhook de WhatsApp: detectar que Chakra dejó de mandar eventos.
//
// Los mensajes nuevos llegan SOLO por el webhook, y cuando Chakra deja de mandarlo
// nadie avisa: `WhatsappAccount.status` se pone en 'active' al conectar y nada lo
// vuelve a tocar. Pasó el 16/11/2026: 9 días sin mensajes con la cuenta
// "conectada", hasta que se sacó y se volvió a agregar el teléfono en Chakra.
//
// Estados (`WhatsappAccount.webhookHealth`), de menos a más grave:
//  - ok
//  - silent: no llega nada hace más de un día y, para el tráfico habitual de la
//    cuenta, ya deberían haber entrado varios mensajes. Es una sospecha.
//  - unconfirmed: mandamos mensajes (persona, bot, agente o automatización) a 2+
//    chats distintos y no llegó ningún evento después: Meta confirma cada envío
//    por el mismo webhook en segundos, así que es casi seguro que está caído.
//  - bad_signature: llegan eventos pero con firma inválida y se rechazan (se
//    cambió el Webhook Secret en Chakra y acá quedó el viejo). Lo marca el webhook.
//  - disconnected: Meta avisó por `account_update` que cortó la conexión del
//    número con la API (p. ej. el celular pasó ~14 días sin abrir la app, ver
//    lib/whatsappDisconnect.js). Es certeza, no sospecha: se avisa en el momento,
//    también por mail. Lo marca el webhook.
//
// Quién cambia qué:
//  - El webhook, con cada evento válido, actualiza `lastWebhookAt` y vuelve a 'ok'.
//    Es la ÚNICA forma de salir de un estado malo: la prueba de que anda es que
//    llegue algo. Salvo con 'disconnected', donde una confirmación de entrega no
//    alcanza (puede ser de un envío anterior al corte): hace falta un mensaje, un
//    eco o el aviso de Meta de que se reconectó.
//  - El cron (`checkAllWebhookHealth`, cada 15 min) solo empeora el estado, nunca
//    lo mejora, y avisa en la campana a los admins una vez por episodio.

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const RANK = { ok: 0, silent: 1, unconfirmed: 2, bad_signature: 3, disconnected: 4 }

// No escribir en la DB por cada evento: con la cuenta sana alcanza con refrescar
// `lastWebhookAt` una vez por minuto (las señales miran horas, no segundos).
const ALIVE_WRITE_EVERY_MS = MIN
// Margen para que llegue la confirmación de un envío antes de sospechar.
const UNCONFIRMED_GRACE_MS = 20 * MIN
const UNCONFIRMED_MIN_CHATS = 2
const SILENT_MIN_MS = DAY
const SILENT_BASELINE_DAYS = 14
const SILENT_MIN_EXPECTED = 5
// Una firma inválida aislada puede ser alguien probando el endpoint; avisar recién
// si persiste (un evento válido la limpia antes).
const BAD_SIGNATURE_NOTIFY_AFTER_MS = 15 * MIN

// Lo que viaja en `whatsapp:health` (y lo que el banner de la bandeja necesita):
// la salud del webhook y el seguimiento de la app del celular (Coexistence).
function healthPayload(account) {
  return {
    accountId: account.id,
    // Ámbito (lib/whatsappScope.js): cada pantalla descarta lo de otro número.
    projectId: account.projectId ?? null,
    webhookHealth: account.webhookHealth,
    webhookHealthSince: account.webhookHealthSince,
    lastWebhookAt: account.lastWebhookAt,
    disconnectReason: account.disconnectReason ?? null,
    coexistence: Boolean(account.coexistence),
    lastAppActivityAt: account.lastAppActivityAt ?? null,
    appReminderStage: account.appReminderStage ?? 0,
  }
}

const RECOVERED_DATA = { webhookHealth: 'ok', webhookHealthSince: null, disconnectReason: null }

/** Volvió a andar: avisa en vivo y apaga los avisos de la campana. */
async function announceRecovered(updated) {
  emitTo(`workspace:${updated.workspaceId}`, 'whatsapp:health', healthPayload(updated))
  await prisma.notification.updateMany({
    where: { workspaceId: updated.workspaceId, type: 'WHATSAPP_CONNECTION', read: false },
    data: { read: true },
  })
}

/**
 * Llegó un evento con firma válida. Best-effort: nunca rompe el webhook.
 * `account` es la fila completa que ya leyó el webhook; `kind` es el tipo del
 * evento parseado (message | status | message_echo).
 */
async function markWebhookAlive(account, now = new Date(), { kind } = {}) {
  try {
    // Una confirmación de entrega no prueba que Meta haya reconectado el número:
    // puede ser de un envío anterior al corte.
    const staysDisconnected = account.webhookHealth === 'disconnected' && kind === 'status'
    const wasUnhealthy = Boolean(account.webhookHealth) && account.webhookHealth !== 'ok' && !staysDisconnected
    const fresh = account.lastWebhookAt && (now - new Date(account.lastWebhookAt)) < ALIVE_WRITE_EVERY_MS
    if (!wasUnhealthy && fresh) return

    const updated = await prisma.whatsappAccount.update({
      where: { id: account.id },
      data: {
        lastWebhookAt: now,
        ...(wasUnhealthy ? RECOVERED_DATA : {}),
      },
    })
    if (!wasUnhealthy) return

    await announceRecovered(updated)
  } catch (err) {
    console.error('[WhatsApp Health] Error marcando el webhook como vivo:', err.message)
  }
}

/**
 * Meta avisó que cortó la conexión del número (`account_update`). Avisa en el
 * momento —campana y mail— y deja el estado hasta que vuelva a entrar algo.
 * Meta reintenta el webhook: el mismo aviso dos veces no re-avisa.
 */
async function markDisconnected(account, reasonKey, now = new Date()) {
  if (account.webhookHealth === 'disconnected' && account.disconnectReason === reasonKey) return account
  const updated = await prisma.whatsappAccount.update({
    where: { id: account.id },
    data: {
      webhookHealth: 'disconnected',
      disconnectReason: reasonKey,
      // Episodio nuevo aunque ya hubiera una sospecha ('silent'): ahora se sabe
      // la causa y vale la pena avisarla. Queda marcado como avisado para que el
      // cron no repita el aviso.
      webhookHealthSince: now,
      webhookHealthNotifiedAt: now,
    },
  })
  emitTo(`workspace:${account.workspaceId}`, 'whatsapp:health', healthPayload(updated))

  const phone = accountPhone(updated)
  const { cause, steps } = describeDisconnect(reasonKey)
  await notifyAccountAdmins(updated, {
    message: notificationMessage(updated, 'disconnected'),
    email: {
      subject: `🔴 El WhatsApp ${phone} se desconectó de BlissTracker`,
      title: 'El WhatsApp se desconectó',
      paragraphs: [
        `Meta avisó que desconectó el número ${phone} de BlissTracker porque ${cause}.`,
        'Mientras siga así, los mensajes nuevos no llegan a la bandeja y el bot no responde.',
      ],
      steps,
    },
  })
  return updated
}

/** Meta avisó que el número se reconectó (o se volvió a dar de alta). */
async function markReconnected(account) {
  if (!account.webhookHealth || account.webhookHealth === 'ok') return account
  const updated = await prisma.whatsappAccount.update({ where: { id: account.id }, data: RECOVERED_DATA })
  await announceRecovered(updated)
  return updated
}

/**
 * Un `account_update` de Meta ya parseado. Devuelve qué pasó ('disconnected' |
 * 'reconnected' | null) para que el webhook registre, si corresponde, que la app
 * del celular se usó (reconectar por Coexistence pasa por la app).
 */
async function handleAccountUpdate(account, event, now = new Date()) {
  if (isDisconnectEvent(event.event)) {
    await markDisconnected(account, disconnectReasonKey(event), now)
    return 'disconnected'
  }
  if (isReconnectEvent(event.event)) {
    await markReconnected(account)
    return 'reconnected'
  }
  // Un aviso que todavía no manejamos (p. ej. PMA_DELETED, visto el 2026-12-22 y
  // sin documentar): queda en el log para poder sumarlo si hace falta.
  console.warn('[WhatsApp Webhook] account_update sin manejar:', event.event, event.reason || '')
  return null
}

/** Llegó un evento con firma inválida (se rechazó). Best-effort. */
async function markBadSignature(account, now = new Date()) {
  try {
    if (account.webhookHealth === 'bad_signature') return
    const updated = await prisma.whatsappAccount.update({
      where: { id: account.id },
      data: { webhookHealth: 'bad_signature', webhookHealthSince: now },
    })
    emitTo(`workspace:${account.workspaceId}`, 'whatsapp:health', healthPayload(updated))
  } catch (err) {
    console.error('[WhatsApp Health] Error marcando firma inválida:', err.message)
  }
}

/**
 * Qué dicen las señales sobre la cuenta ahora. No mira el estado guardado salvo
 * bad_signature (esa la decide el webhook, acá no hay forma de verla).
 */
async function evaluateAccount(account, now = new Date()) {
  // Estos dos los decide el webhook; acá no hay forma de verlos.
  if (account.webhookHealth === 'bad_signature' || account.webhookHealth === 'disconnected') {
    return account.webhookHealth
  }

  const since = new Date(account.lastWebhookAt || account.connectedAt)

  // Señal 1: envíos nuestros sin ningún evento posterior. `app_echo` no cuenta:
  // esos mensajes llegaron POR el webhook.
  const unconfirmed = await prisma.whatsappMessage.findMany({
    where: {
      conversation: { accountId: account.id },
      direction: 'out',
      senderType: { not: 'app_echo' },
      createdAt: { gt: since, lte: new Date(now - UNCONFIRMED_GRACE_MS) },
    },
    distinct: ['conversationId'],
    select: { conversationId: true },
    take: UNCONFIRMED_MIN_CHATS,
  })
  if (unconfirmed.length >= UNCONFIRMED_MIN_CHATS) return 'unconfirmed'

  // Señal 2: silencio más largo que lo normal para esta cuenta. La base son los
  // mensajes que llegaron por el webhook en los 14 días ANTERIORES al silencio
  // (contar el silencio mismo bajaría la base y lo escondería).
  const silenceMs = now - since
  if (silenceMs >= SILENT_MIN_MS) {
    const baseline = await prisma.whatsappMessage.count({
      where: {
        conversation: { accountId: account.id },
        createdAt: { gte: new Date(since - SILENT_BASELINE_DAYS * DAY), lte: since },
        OR: [{ direction: 'in' }, { senderType: 'app_echo' }],
      },
    })
    const expected = (baseline / SILENT_BASELINE_DAYS) * (silenceMs / DAY)
    if (expected >= SILENT_MIN_EXPECTED) return 'silent'
  }

  return 'ok'
}

function accountPhone(account) {
  return account.displayPhoneNumber || account.phoneNumberId
}

function notificationMessage(account, health) {
  const phone = accountPhone(account)
  if (health === 'disconnected') {
    const { cause, steps } = describeDisconnect(account.disconnectReason)
    return `Meta desconectó el WhatsApp ${phone} de BlissTracker porque ${cause}. ${steps.join(' ')}`
  }
  if (health === 'bad_signature') {
    return `El WhatsApp ${phone} está rechazando mensajes por firma inválida. Revisá que el Webhook Secret cargado coincida con el de Chakra.`
  }
  if (health === 'unconfirmed') {
    return `El WhatsApp ${phone} dejó de recibir mensajes: lo que se manda no recibe confirmación de entrega. Revisá la conexión del número en Chakra.`
  }
  return `El WhatsApp ${phone} no recibe mensajes hace más de lo habitual. Puede que se haya desconectado: revisá el número en Chakra.`
}

/**
 * Campana a los admins y owners activos del workspace —y, si el número es de un
 * proyecto, también a su equipo (lib/whatsappScope.js)— y, si viene `email`
 * ({ subject, title, paragraphs, steps, tone? }), también un mail a cada uno. Lo
 * usa también el recordatorio de la app del celular (whatsappAppActivity.service.js).
 */
async function notifyAccountAdmins(account, { type = 'WHATSAPP_CONNECTION', message, email = null }) {
  const projectTeam = account.projectId != null ? await scopeRecipientIds(account.workspaceId, account.projectId) : []
  const admins = await prisma.workspaceMember.findMany({
    where: {
      workspaceId: account.workspaceId, active: true,
      OR: [{ role: { in: ['admin', 'owner'] } }, ...(projectTeam.length ? [{ userId: { in: projectTeam } }] : [])],
    },
    select: email ? { userId: true, user: { select: { email: true, name: true } } } : { userId: true },
  })
  if (admins.length === 0) return
  await prisma.notification.createMany({
    // projectId: la campana lleva al WhatsApp del proyecto (NotificationBell.jsx).
    data: admins.map(({ userId }) => ({ userId, workspaceId: account.workspaceId, projectId: account.projectId ?? null, type, message })),
  })
  for (const { userId } of admins) emitTo(`user:${userId}`, 'notification:new', { type })

  if (!email) return
  // Requires perezosos: el mail es lo único de este servicio que necesita Resend.
  const { sendWhatsappAccountAlertEmail } = require('./email.service')
  const { workspaceUrl } = require('../lib/publicUrls')
  const workspace = await prisma.workspace.findUnique({
    where: { id: account.workspaceId },
    select: { name: true, slug: true },
  })
  // El de Ventas: los destinatarios son admins y su Ventas vive en /admin/ventas.
  // El de un proyecto: el módulo WhatsApp (Fase 4 del plan).
  const url = workspaceUrl(workspace?.slug, account.projectId != null ? `/whatsapp?projectId=${account.projectId}&tab=config` : '/admin/ventas?tab=whatsapp')
  for (const { user } of admins) {
    if (!user?.email) continue
    await sendWhatsappAccountAlertEmail(user.email, {
      name: user.name, workspaceName: workspace?.name || '', url, ...email,
    }, account.workspaceId)
  }
}

async function notifyAdmins(account, health) {
  await notifyAccountAdmins(account, { message: notificationMessage(account, health) })
}

/** Una cuenta: aplica la transición (solo hacia peor) y avisa una vez por episodio. */
async function checkAccount(account, now = new Date()) {
  const current = account.webhookHealth || 'ok'
  const evaluated = await evaluateAccount(account, now)
  let next = account
  if (RANK[evaluated] > RANK[current]) {
    next = await prisma.whatsappAccount.update({
      where: { id: account.id },
      data: {
        webhookHealth: evaluated,
        // Un episodio empieza al salir de 'ok'; empeorar dentro del mismo episodio
        // (silent → unconfirmed) no lo reinicia, así no se vuelve a avisar.
        ...(current === 'ok' ? { webhookHealthSince: now } : {}),
      },
    })
    emitTo(`workspace:${account.workspaceId}`, 'whatsapp:health', healthPayload(next))
  }

  const health = next.webhookHealth || 'ok'
  if (health === 'ok' || !next.webhookHealthSince) return health
  const since = new Date(next.webhookHealthSince)
  const alreadyNotified = next.webhookHealthNotifiedAt && new Date(next.webhookHealthNotifiedAt) >= since
  if (alreadyNotified) return health
  if (health === 'bad_signature' && (now - since) < BAD_SIGNATURE_NOTIFY_AFTER_MS) return health

  await notifyAdmins(next, health)
  await prisma.whatsappAccount.update({
    where: { id: account.id },
    data: { webhookHealthNotifiedAt: now },
  })
  return health
}

/** Cron: todas las cuentas. Cada una aislada — un error no corta las demás. */
async function checkAllWebhookHealth(now = new Date()) {
  // Un número desconectado a mano no recibe nada a propósito: no se vigila.
  const accounts = await prisma.whatsappAccount.findMany({ where: { status: { not: DISCONNECTED } } })
  const activeScopes = new Map()
  for (const account of accounts) {
    try {
      // Un proyecto con la sección apagada o sin el flag no se vigila.
      if (!(await isScopeActive(account.workspaceId, account.projectId ?? null, activeScopes))) continue
      await checkAccount(account, now)
    } catch (err) {
      console.error(`[WhatsApp Health] Error revisando la cuenta ${account.id}:`, err.message)
    }
  }
}

module.exports = {
  markWebhookAlive,
  markBadSignature,
  markDisconnected,
  markReconnected,
  handleAccountUpdate,
  evaluateAccount,
  checkAccount,
  checkAllWebhookHealth,
  healthPayload,
  notifyAccountAdmins,
  accountPhone,
}
