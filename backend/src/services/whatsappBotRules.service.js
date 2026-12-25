const prisma = require('../lib/prisma')
const { emitTo } = require('../lib/socket')
const { dateStringInTz } = require('../utils/dates')
const { monthlyUsage } = require('./whatsappBotUsage.service')
const { findBotConfig, scopeRecipientIds } = require('../lib/whatsappScope')

// Reglas de comportamiento del bot de WhatsApp (Fase 2 del plan de WhatsApp por
// proyecto): horario de atención, retiro cuando responde una persona y tope
// mensual de gasto de IA. El motor (whatsappBot.service.js) las consulta en
// cada mensaje; acá viven el cálculo y la validación, sin WhatsApp de por medio.

const DEFAULT_TZ = 'America/Argentina/Buenos_Aires'
const SCHEDULE_MODES = ['always', 'hours']
const MAX_RANGES_PER_DAY = 4
const OUT_OF_HOURS_EVERY_MS = 12 * 60 * 60 * 1000
const MAX_CAP_USD = 100000
const DAY_MINUTES = 24 * 60

// ─── Horario ─────────────────────────────────────────────────────────────────

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/**
 * Valida y normaliza las franjas del horario: `[{ day, from, to }]` con `day`
 * 0-6 (0 = domingo, como Date#getDay), horas 'HH:MM' ('24:00' para cerrar a
 * medianoche) y `from` < `to` (una franja que cruza la medianoche se carga como
 * dos). Devuelve `{ ok, schedule }` o `{ ok: false, error }`.
 */
function sanitizeSchedule(input) {
  if (input == null) return { ok: true, schedule: [] }
  if (!Array.isArray(input)) return { ok: false, error: 'El horario tiene que ser una lista de franjas' }
  const perDay = new Map()
  const schedule = []
  for (const r of input) {
    const day = Number(r?.day)
    const from = String(r?.from || '')
    const to = String(r?.to || '')
    if (!Number.isInteger(day) || day < 0 || day > 6) return { ok: false, error: 'Día inválido en el horario' }
    if (!TIME_RE.test(from) || !TIME_RE.test(to) || from === '24:00') return { ok: false, error: 'Hora inválida en el horario (HH:MM)' }
    if (toMinutes(from) >= toMinutes(to)) return { ok: false, error: 'En cada franja, la hora de inicio tiene que ser anterior a la de cierre' }
    const count = (perDay.get(day) || 0) + 1
    if (count > MAX_RANGES_PER_DAY) return { ok: false, error: `Como mucho ${MAX_RANGES_PER_DAY} franjas por día` }
    perDay.set(day, count)
    schedule.push({ day, from, to })
  }
  schedule.sort((a, b) => a.day - b.day || toMinutes(a.from) - toMinutes(b.from))
  return { ok: true, schedule }
}

/** Día de la semana (0 = domingo) y minutos desde la medianoche en la zona `tz`. */
function localParts(date, tz = DEFAULT_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const get = type => parts.find(p => p.type === type)?.value
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) }
}

function rangesOf(config) {
  return Array.isArray(config?.schedule) ? config.schedule : []
}

/** ¿El bot atiende ahora? Siempre, salvo en modo 'hours' fuera de las franjas. */
function isWithinSchedule(config, now = new Date(), tz = DEFAULT_TZ) {
  if (config?.scheduleMode !== 'hours') return true
  const { day, minutes } = localParts(now, tz)
  return rangesOf(config).some(r => r.day === day && toMinutes(r.from) <= minutes && minutes < toMinutes(r.to))
}

/**
 * Próxima apertura después de `now` (el inicio de la próxima franja), o null si
 * el horario no tiene ninguna. Se calcula en la hora local del workspace; si
 * hay un cambio de horario en el medio, se corrige una vez.
 */
function nextOpening(config, now = new Date(), tz = DEFAULT_TZ) {
  const ranges = rangesOf(config)
  if (ranges.length === 0) return null
  const { day, minutes } = localParts(now, tz)
  for (let offset = 0; offset <= 7; offset++) {
    const weekday = (day + offset) % 7
    const starts = ranges.filter(r => r.day === weekday).map(r => toMinutes(r.from)).sort((a, b) => a - b)
    const start = starts.find(m => offset > 0 || m > minutes)
    if (start == null) continue
    const base = new Date(now)
    base.setSeconds(0, 0)
    let at = new Date(base.getTime() + (offset * DAY_MINUTES + start - minutes) * 60 * 1000)
    const drift = localParts(at, tz).minutes - start
    if (drift !== 0) at = new Date(at.getTime() - drift * 60 * 1000)
    return at
  }
  return null
}

/** ¿Toca mandar el mensaje de fuera de horario? Como mucho uno cada 12 h por conversación. */
function shouldSendOutOfHours(config, conversation, now = new Date()) {
  if (!config?.outOfHoursMessage?.trim()) return false
  const last = conversation?.outOfHoursNotifiedAt
  return !last || now - new Date(last) >= OUT_OF_HOURS_EVERY_MS
}

async function workspaceTimezone(workspaceId) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } })
  return ws?.timezone || DEFAULT_TZ
}

// ─── Tope mensual ────────────────────────────────────────────────────────────

/** null/''/0 = sin tope; si no, un número positivo (con tope de cordura). */
function sanitizeCostCap(input) {
  if (input === null || input === '' || input === undefined) return { ok: true, value: null }
  const n = Number(input)
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'El tope mensual tiene que ser un monto en USD' }
  if (n === 0) return { ok: true, value: null }
  if (n > MAX_CAP_USD) return { ok: false, error: `El tope mensual no puede superar USD ${MAX_CAP_USD}` }
  return { ok: true, value: Math.round(n * 100) / 100 }
}

/**
 * Gasto de IA del bot en el mes en curso contra su tope. Suma respuestas,
 * pruebas del playground y resumen de documentos (es plata real). Sin tope:
 * `{ capUsd: null, reached: false }` sin consultar nada.
 */
async function capStatus(config, workspaceId, { projectId = null, tz = null, now = new Date() } = {}) {
  const capUsd = config?.monthlyCostCapUsd != null ? Number(config.monthlyCostCapUsd) : null
  if (!capUsd) return { capUsd: null, spentUsd: null, reached: false, month: null }
  const month = dateStringInTz(now, tz || await workspaceTimezone(workspaceId)).slice(0, 7)
  const usage = await monthlyUsage(workspaceId, month, { projectId })
  const spentUsd = usage.cost.total
  return { capUsd, spentUsd, reached: spentUsd >= capUsd, month }
}

/**
 * Avisa al equipo comercial que el bot llegó al tope — una sola vez por mes:
 * el `updateMany` condicionado a `capNotifiedMonth` hace que dos mensajes que
 * llegan juntos no avisen dos veces. Best-effort.
 */
async function notifyCapReached({ workspaceId, projectId = null, configId, capUsd, month }) {
  try {
    const claimed = await prisma.whatsappBotConfig.updateMany({
      where: { id: configId, OR: [{ capNotifiedMonth: null }, { capNotifiedMonth: { not: month } }] },
      data: { capNotifiedMonth: month },
    })
    if (claimed.count !== 1) return false
    // Ventas: el equipo comercial; un proyecto: su equipo (lib/whatsappScope.js).
    const recipients = await scopeRecipientIds(workspaceId, projectId)
    if (recipients.length === 0) return true
    const message = `El bot de WhatsApp llegó al tope mensual de USD ${capUsd.toLocaleString('es-AR', { maximumFractionDigits: 2 })}: no responde más hasta el mes que viene o hasta que se suba el tope. Los mensajes nuevos quedan para el equipo.`
    await prisma.notification.createMany({
      data: recipients.map(userId => ({ userId, workspaceId, projectId: projectId ?? null, type: 'WHATSAPP_BOT_CAP', message })),
    })
    for (const userId of recipients) emitTo(`user:${userId}`, 'notification:new', { type: 'WHATSAPP_BOT_CAP' })
    return true
  } catch (err) {
    console.error('[WhatsApp Bot] Error avisando el tope mensual:', err.message)
    return false
  }
}

// ─── Una persona respondió ───────────────────────────────────────────────────

/**
 * Con `stopOnHumanReply` prendido, una respuesta humana (desde la app o desde
 * el celular) saca al bot de la conversación hasta que alguien se la devuelva.
 * Los mensajes del motor de reglas (`system`) y del propio bot no llegan acá.
 * Best-effort: nunca rompe el envío ni el webhook.
 */
async function stopBotOnHumanReply({ workspaceId, projectId = null, conversationId, reason }) {
  try {
    const config = await findBotConfig(workspaceId, projectId, { select: { stopOnHumanReply: true } })
    if (!config?.stopOnHumanReply) return false
    const updated = await prisma.whatsappConversation.updateMany({
      where: { id: conversationId, botEnabled: true },
      data: { botEnabled: false, botStoppedReason: reason, botReplyDueAt: null, botNote: null, agentControlId: null, agentControlName: null },
    })
    if (updated.count !== 1) return false
    const payload = { conversationId, projectId, botEnabled: false, agentControl: null, agentControlName: null, botStoppedReason: reason, botNote: null }
    emitTo(`workspace:${workspaceId}`, 'whatsapp:bot', payload)
    return true
  } catch (err) {
    console.error('[WhatsApp Bot] Error retirando al bot después de una respuesta humana:', err.message)
    return false
  }
}

module.exports = {
  DEFAULT_TZ, SCHEDULE_MODES, OUT_OF_HOURS_EVERY_MS,
  sanitizeSchedule, localParts, isWithinSchedule, nextOpening, shouldSendOutOfHours, workspaceTimezone,
  sanitizeCostCap, capStatus, notifyCapReached, stopBotOnHumanReply,
}
