// Seguimiento de propuestas sin respuesta: configuración y cálculo de fechas (puro,
// sin DB). Lo que toca la base está en services/proposalFollowup.service.js.

const DEFAULT_FOLLOWUP_DAYS = [7, 14]
const MAX_FOLLOWUPS = 5
const MAX_FOLLOWUP_DAY = 90
// Si un seguimiento se resolvió tarde, el siguiente no cae al otro día: se corre para
// dejar al menos esta distancia.
const MIN_GAP_DAYS = 3

// Cierre automático: a los `closeDay` días sin respuesta el lead pasa a Perdido y se
// archiva. null = no se cierra solo.
const DEFAULT_CLOSE_DAY = 30
const MAX_CLOSE_DAY = 180
// Se avisa con esta anticipación, y nunca se cierra sin haberla dado.
const WARN_DAYS = 3
// Aire que se le deja al cliente para contestar después del último contacto.
const CLOSE_GAP_DAYS = 7
const EXTEND_DAYS = 15

/** Días saneados (enteros únicos, ordenados) o null si la lista no es válida. */
function parseFollowupDays(input) {
  if (!Array.isArray(input) || input.length === 0) return null
  const days = [...new Set(input.map(Number))]
  if (days.length > MAX_FOLLOWUPS) return null
  if (days.some(d => !Number.isInteger(d) || d < 1 || d > MAX_FOLLOWUP_DAY)) return null
  return days.sort((a, b) => a - b)
}

/** ¿Es un día de cierre válido para esos seguimientos? null (no cerrar) también vale. */
function isValidCloseDay(closeDay, days) {
  if (closeDay === null) return true
  return Number.isInteger(closeDay) && closeDay <= MAX_CLOSE_DAY && closeDay >= days[days.length - 1] + CLOSE_GAP_DAYS
}

/** Config del workspace. Apagada salvo que alguien la haya prendido. */
function followupConfigOf(workspace) {
  const raw = workspace?.salesProposalFollowup
  const days = parseFollowupDays(raw?.days) || DEFAULT_FOLLOWUP_DAYS
  const closeDay = raw?.closeDay !== undefined && isValidCloseDay(raw.closeDay, days)
    ? raw.closeDay
    : Math.max(DEFAULT_CLOSE_DAY, days[days.length - 1] + CLOSE_GAP_DAYS)
  return { enabled: raw?.enabled === true, days, closeDay }
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * El seguimiento que sigue después del día `afterDay` (0 = el primero), o null si ya
 * no quedan. `startDate` y `today` son "YYYY-MM-DD" en la zona del workspace.
 */
function nextFollowup({ days, startDate, today, afterDay = 0 }) {
  const day = days.find(d => d > afterDay)
  if (!day) return null
  const planned = addDays(startDate, day)
  if (afterDay === 0) return { day, date: planned }
  const earliest = addDays(today, MIN_GAP_DAYS)
  return { day, date: planned < earliest ? earliest : planned }
}

const dayIn = (date, tz) => new Date(date).toLocaleDateString('en-CA', { timeZone: tz })
const latest = (...dates) => dates.filter(Boolean).sort().pop()

/**
 * Cuándo se cierra solo un lead en Propuesta y qué toca hacer hoy. La usan el proceso
 * diario y la ficha del lead, para que digan lo mismo.
 *
 * - Una acción pendiente para hoy o más adelante frena todo: hay algo planeado.
 * - Un seguimiento vencido sin hacer también frena el cierre, pero se avisa igual.
 * - Haber contactado al cliente (una acción resuelta) corre el cierre si está muy cerca.
 *
 * @param {object} lead con `actions: [{ status, dueAt, doneAt, followupDay }]`
 * @returns {{ date: string, step: 'wait'|'warn'|'hold'|'close', waitingFor: null|'action'|'followup' }|null}
 *   null = no se cierra solo. 'wait' = todavía falta; 'hold' = ya se avisó y se espera.
 */
function closePlan({ lead, config, today, tz }) {
  if (!config.enabled || config.closeDay === null) return null
  if (lead.status !== 'propuesta' || lead.archived || !lead.proposalFollowupStartedAt || lead.proposalRepliedAt) return null

  const pending = lead.actions.filter(a => a.status === 'pending' && a.dueAt)
  const lastDone = latest(...lead.actions.filter(a => a.doneAt).map(a => dayIn(a.doneAt, tz)))
  const due = latest(
    lead.proposalExtendedTo
      ? dayIn(lead.proposalExtendedTo, tz)
      : addDays(dayIn(lead.proposalFollowupStartedAt, tz), config.closeDay),
    lastDone && addDays(lastDone, CLOSE_GAP_DAYS),
  )
  if (pending.some(a => dayIn(a.dueAt, tz) >= today)) return { date: due, step: 'wait', waitingFor: 'action' }

  const waitingFor = pending.some(a => a.followupDay) ? 'followup' : null
  if (today < addDays(due, -WARN_DAYS)) return { date: due, step: 'wait', waitingFor }

  const warnedAt = lead.proposalCloseWarnedAt
  const date = latest(due, addDays(warnedAt ? dayIn(warnedAt, tz) : today, WARN_DAYS))
  if (!warnedAt) return { date, step: 'warn', waitingFor }
  return { date, step: !waitingFor && today >= date ? 'close' : 'hold', waitingFor }
}

module.exports = {
  DEFAULT_FOLLOWUP_DAYS, MAX_FOLLOWUPS, MAX_FOLLOWUP_DAY, MIN_GAP_DAYS,
  MAX_CLOSE_DAY, CLOSE_GAP_DAYS, EXTEND_DAYS,
  parseFollowupDays, isValidCloseDay, followupConfigOf, nextFollowup, addDays, closePlan,
}
