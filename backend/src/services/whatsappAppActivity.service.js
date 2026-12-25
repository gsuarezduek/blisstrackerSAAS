const prisma = require('../lib/prisma')
const { emitTo } = require('../lib/socket')
const { healthPayload, notifyAccountAdmins, accountPhone } = require('./whatsappWebhookHealth.service')

// Recordatorio de abrir la app de WhatsApp Business en un número con Coexistence.
//
// Con Coexistence el número funciona a la vez en la app del celular y en la API.
// Meta corta la conexión con la API si el celular pasa "approximately 14 days"
// inactivo (account_update PARTNER_REMOVED con PRIMARY_INACTIVITY; 360dialog
// recomienda abrir la app cada 13). Quien contesta todo desde BlissTracker se
// olvida del celular, y el número deja de recibir mensajes sin que nadie lo note.
//
// BlissTracker no ve cuándo se abre la app. Las únicas señales son:
//  - un eco (`smb_message_echoes`): alguien mandó algo desde la app;
//  - el botón "Ya abrí la app" de la bandeja, para cuando se abre sin mandar nada;
//  - que Meta avise que el número se reconectó (reconectar pasa por la app).
// Con eso se lleva `lastAppActivityAt`, y el cron avisa a los 10 y a los 12 días,
// campana y mail a los admins. Si Meta igual lo desconecta, el aviso lo da
// whatsappWebhookHealth.service.js (estado 'disconnected').

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const DEFAULT_TZ = 'America/Argentina/Buenos_Aires'

// Días calendario sin actividad para cada aviso (etapa 1 y 2). Espejo en
// frontend/src/lib/whatsappAppActivity.js.
const REMINDER_DAYS = [10, 12]
// Meta corta a los ~14 días: lo que se le dice al equipo que le queda.
const META_CUTOFF_DAYS = 14

// Un eco por mensaje mandado desde el celular: con refrescar una vez por hora
// alcanza (los avisos miran días).
const ACTIVITY_WRITE_EVERY_MS = HOUR

/** 'YYYY-MM-DD' de `date` en la zona `tz`. */
function localDateKey(date, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/**
 * Días calendario entre `from` y `now` en la zona del workspace. Calendario y no
 * 24 h: el cron corre a la mañana, y así el aviso de los 12 días llega entre los
 * 11,4 y los 12,4 días reales, nunca más tarde.
 */
function calendarDaysSince(from, now = new Date(), tz = DEFAULT_TZ) {
  const a = Date.parse(`${localDateKey(new Date(from), tz)}T00:00:00Z`)
  const b = Date.parse(`${localDateKey(now, tz)}T00:00:00Z`)
  return Math.round((b - a) / DAY)
}

/** 0 = sin aviso, 1 = el de 10 días, 2 = el de 12. */
function reminderStageFor(days) {
  if (days >= REMINDER_DAYS[1]) return 2
  if (days >= REMINDER_DAYS[0]) return 1
  return 0
}

/**
 * Se usó la app del celular. `detected`: la señal prueba que el número usa
 * Coexistence (un eco), así que lo marca aunque nadie lo haya configurado.
 * `force`: escribe aunque se haya registrado hace menos de una hora (el botón).
 * Best-effort: nunca rompe el webhook. Devuelve la fila actualizada.
 */
async function markAppActivity(account, now = new Date(), { detected = false, force = false } = {}) {
  try {
    if (!account.coexistence && !detected) return account
    const last = account.lastAppActivityAt ? new Date(account.lastAppActivityAt) : null
    const fresh = account.coexistence && last && (now - last) < ACTIVITY_WRITE_EVERY_MS && !account.appReminderStage
    if (fresh && !force) return account

    const updated = await prisma.whatsappAccount.update({
      where: { id: account.id },
      data: { coexistence: true, lastAppActivityAt: now, appReminderStage: 0 },
    })
    // Los recordatorios que ya salieron dejan de aplicar.
    if (account.appReminderStage > 0) {
      await prisma.notification.updateMany({
        where: { workspaceId: account.workspaceId, type: 'WHATSAPP_APP_INACTIVE', read: false },
        data: { read: true },
      })
    }
    // El banner de la bandeja depende de esto; sin aviso activo ni cambio de modo
    // no hay nada nuevo que mostrar.
    if (account.appReminderStage > 0 || !account.coexistence || force) {
      emitTo(`workspace:${account.workspaceId}`, 'whatsapp:health', healthPayload(updated))
    }
    return updated
  } catch (err) {
    console.error('[WhatsApp App] Error registrando actividad de la app:', err.message)
    return account
  }
}

function reminderTexts(account, days, stage) {
  const phone = accountPhone(account)
  const left = META_CUTOFF_DAYS - days
  const deadline = left > 0
    ? `Meta lo desconecta de BlissTracker si el celular pasa unos ${META_CUTOFF_DAYS} días sin abrir la app: quedan unos ${left}.`
    : `Meta lo desconecta de BlissTracker cuando el celular pasa unos ${META_CUTOFF_DAYS} días sin abrir la app, así que puede pasar en cualquier momento.`
  const lastSeen = `Hace ${days} días que no vemos actividad en la app de WhatsApp Business del número ${phone}.`
  const ifOpened = 'Si ya la abriste sin mandar nada, tocá «Ya abrí la app» en la bandeja de WhatsApp.'

  return {
    message: `${lastSeen} ${deadline} Abrila en el celular. ${ifOpened}`,
    email: {
      subject: stage >= 2
        ? `⚠️ Abrí hoy la app de WhatsApp Business del ${phone}`
        : `Abrí la app de WhatsApp Business del ${phone}`,
      title: stage >= 2 ? 'El WhatsApp se puede desconectar pronto' : 'Hace días que no se abre la app de WhatsApp',
      tone: stage >= 2 ? 'red' : 'amber',
      paragraphs: [
        lastSeen,
        deadline,
        'BlissTracker no puede ver cuándo abrís la app: solo ve los mensajes que se mandan desde el celular.',
      ],
      steps: [
        'Abrí la app de WhatsApp Business en el celular de ese número (alcanza con abrirla).',
        ifOpened,
      ],
    },
  }
}

/**
 * Una cuenta: si cruzó un umbral que todavía no se avisó, avisa (campana y mail).
 * Devuelve la etapa en la que queda.
 */
async function checkAccountAppActivity(account, now = new Date()) {
  const current = account.appReminderStage || 0
  if (!account.coexistence || !account.lastAppActivityAt) return current
  if (account.status !== 'active' || account.webhookHealth === 'disconnected') return current

  const days = calendarDaysSince(account.lastAppActivityAt, now, account.workspace?.timezone || DEFAULT_TZ)
  const stage = reminderStageFor(days)
  if (stage <= current) return current

  // Reclamo condicionado: si en el medio llegó un eco o dos corridas se pisan,
  // no se avisa de más.
  const { count } = await prisma.whatsappAccount.updateMany({
    where: { id: account.id, appReminderStage: { lt: stage }, lastAppActivityAt: account.lastAppActivityAt },
    data: { appReminderStage: stage },
  })
  if (count === 0) return current

  const { message, email } = reminderTexts(account, days, stage)
  await notifyAccountAdmins(account, { type: 'WHATSAPP_APP_INACTIVE', message, email })
  emitTo(`workspace:${account.workspaceId}`, 'whatsapp:health', healthPayload({ ...account, appReminderStage: stage }))
  return stage
}

/** Cron: todas las cuentas con Coexistence. Cada una aislada. */
async function checkAllAppActivity(now = new Date()) {
  const accounts = await prisma.whatsappAccount.findMany({
    where: { coexistence: true, status: 'active' },
    include: { workspace: { select: { timezone: true } } },
  })
  const { isScopeActive } = require('../lib/whatsappScope')
  const activeScopes = new Map()
  for (const account of accounts) {
    try {
      // Mismo criterio que la salud del webhook: un proyecto apagado no se vigila.
      if (!(await isScopeActive(account.workspaceId, account.projectId ?? null, activeScopes))) continue
      await checkAccountAppActivity(account, now)
    } catch (err) {
      console.error(`[WhatsApp App] Error revisando la cuenta ${account.id}:`, err.message)
    }
  }
}

module.exports = {
  REMINDER_DAYS,
  calendarDaysSince,
  reminderStageFor,
  markAppActivity,
  checkAccountAppActivity,
  checkAllAppActivity,
}
