// Seguimiento de propuestas sin respuesta: configuración y cálculo de fechas (puro,
// sin DB). Lo que toca la base está en services/proposalFollowup.service.js.

const DEFAULT_FOLLOWUP_DAYS = [7, 14]
const MAX_FOLLOWUPS = 5
const MAX_FOLLOWUP_DAY = 90
// Si un seguimiento se resolvió tarde, el siguiente no cae al otro día: se corre para
// dejar al menos esta distancia.
const MIN_GAP_DAYS = 3

/** Días saneados (enteros únicos, ordenados) o null si la lista no es válida. */
function parseFollowupDays(input) {
  if (!Array.isArray(input) || input.length === 0) return null
  const days = [...new Set(input.map(Number))]
  if (days.length > MAX_FOLLOWUPS) return null
  if (days.some(d => !Number.isInteger(d) || d < 1 || d > MAX_FOLLOWUP_DAY)) return null
  return days.sort((a, b) => a - b)
}

/** Config del workspace. Apagada salvo que alguien la haya prendido. */
function followupConfigOf(workspace) {
  const raw = workspace?.salesProposalFollowup
  return {
    enabled: raw?.enabled === true,
    days: parseFollowupDays(raw?.days) || DEFAULT_FOLLOWUP_DAYS,
  }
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

module.exports = {
  DEFAULT_FOLLOWUP_DAYS, MAX_FOLLOWUPS, MAX_FOLLOWUP_DAY, MIN_GAP_DAYS,
  parseFollowupDays, followupConfigOf, nextFollowup,
}
