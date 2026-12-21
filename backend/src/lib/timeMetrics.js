// Helpers de tiempo y métricas de tareas, compartidos entre el servicio de
// memoria de insights y el controller de productividad del admin.

const { monthBounds, prevMonthStr } = require('./monthUtils')
const { DEFAULT_TZ } = require('../utils/dates')

// Offset UTC para una timezone, p.ej. "-03:00" o "+05:30".
function tzOffsetStr(tz) {
  const now   = new Date()
  const local = new Date(now.toLocaleString('en-US', { timeZone: tz }))
  const utc   = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }))
  const diffMins = Math.round((local - utc) / 60000)
  const sign  = diffMins >= 0 ? '+' : '-'
  const abs   = Math.abs(diffMins)
  const h     = Math.floor(abs / 60).toString().padStart(2, '0')
  const m     = (abs % 60).toString().padStart(2, '0')
  return `${sign}${h}:${m}`
}

// Lunes (YYYY-MM-DD) de hace n semanas, en la timezone dada.
function getNWeeksAgoMonday(n, tz) {
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  const [y, m, d] = todayStr.split('-').map(Number)
  const today = new Date(y, m - 1, d)
  const dow = today.getDay()
  const daysToMonday = dow === 0 ? 6 : dow - 1
  const monday = new Date(today)
  monday.setDate(today.getDate() - daysToMonday - n * 7)
  return monday.toISOString().slice(0, 10)
}

// Suma n días (puede ser negativo) a una fecha YYYY-MM-DD. Devuelve YYYY-MM-DD.
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// Cantidad de días hábiles (lunes a viernes) entre dos fechas YYYY-MM-DD, inclusive.
function businessDaysBetween(startStr, endStr) {
  if (!startStr || !endStr || startStr > endStr) return 0
  let count = 0
  const end = new Date(endStr + 'T00:00:00Z')
  for (let d = new Date(startStr + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

// Cantidad de días entre dos fechas YYYY-MM-DD, ambas inclusive.
function daysBetweenInclusive(fromStr, toStr) {
  return Math.round((new Date(toStr + 'T00:00:00Z') - new Date(fromStr + 'T00:00:00Z')) / 86400000) + 1
}

// Período de comparación de productividad, en la timezone dada.
//   'current'  → mes en curso (1 → AYER) vs los MISMOS días del mes anterior (ventanas de igual
//                largo, para que los números absolutos sean comparables y no parezca que "trabajó
//                menos" por estar el mes a medias). Ej: hoy 13/jun → 1–12/jun vs 1–12/may.
//   'previous' → mes anterior completo vs ante-anterior completo.
//   'custom'   → rango libre `{ from, to }` (YYYY-MM-DD, validado por el caller), comparado
//                contra el período inmediatamente anterior de igual duración. Cubre tanto "un
//                mes específico de hace tiempo" como rangos de varios meses (trimestre, etc.).
// El día de HOY nunca se incluye en 'current' ni en 'custom' (se recorta a ayer): mientras el día
// está en curso, "horas disponibles" ya contaría la jornada completa pero "horas registradas" solo
// tareas ya completadas, dando una comparación engañosa que se corrige sola de un día para el otro
// en vez de tener que ir subiendo en tiempo real. Único caso límite: si no hay ningún día cerrado
// en el rango (el 1° del mes, o un rango de un solo día que es hoy), se acepta ese día tal cual.
// Devuelve fechas YYYY-MM-DD: { mode, curStart, curEnd, prevStart, prevEnd, lengthMatched }.
// El rango de consulta es [prevStart, curEnd]; el bucketing usa las dos ventanas explícitas.
function getProductivityPeriod(mode, tz, opts = {}) {
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  const yesterday = addDays(todayStr, -1)
  const curMonth = todayStr.slice(0, 7) // YYYY-MM

  if (mode === 'custom') {
    const { from } = opts
    const to = opts.to > yesterday ? (yesterday < from ? from : yesterday) : opts.to
    const days = daysBetweenInclusive(from, to)
    const prevEnd   = addDays(from, -1)
    const prevStart = addDays(prevEnd, -(days - 1))
    return { mode: 'custom', curStart: from, curEnd: to, prevStart, prevEnd, lengthMatched: true }
  }

  if (mode === 'previous') {
    const analyzed = prevMonthStr(curMonth)        // mes "actual" del análisis = mes anterior completo
    const prior    = prevMonthStr(analyzed)
    const cur  = monthBounds(analyzed)
    const prev = monthBounds(prior)
    return { mode: 'previous', curStart: cur.startDate, curEnd: cur.endDate, prevStart: prev.startDate, prevEnd: prev.endDate, lengthMatched: false }
  }

  const prevMonth = prevMonthStr(curMonth)
  const cur  = monthBounds(curMonth)
  const prev = monthBounds(prevMonth)
  // curEnd = ayer, salvo el 1° del mes (no hay "ayer" dentro del mismo mes → se acepta ese día).
  const curEnd = yesterday >= cur.startDate ? yesterday : cur.startDate
  // Ventana previa del mismo largo: 1° → mismo día del mes anterior (clamp al último día del mes previo).
  const dayOfMonth  = Number(curEnd.slice(8, 10))
  const prevLastDay = Number(prev.endDate.slice(8, 10))
  const clampedDay  = Math.min(dayOfMonth, prevLastDay)
  const prevEnd     = `${prevMonth}-${String(clampedDay).padStart(2, '0')}`
  return { mode: 'current', curStart: cur.startDate, curEnd, prevStart: prev.startDate, prevEnd, lengthMatched: true }
}

// Fecha (YYYY-MM-DD) de hace n días, en la timezone dada.
function daysAgo(n, tz) {
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  const [y, m, d] = todayStr.split('-').map(Number)
  const date = new Date(y, m - 1, d - n)
  return date.toISOString().slice(0, 10)
}

// Offset de una timezone, en minutos, EN UN INSTANTE DADO (positivo al este de UTC).
// Formatea la hora de pared de la zona y la re-interpreta como UTC: la diferencia contra
// el instante real es el offset. Es date-aware a propósito — una zona con horario de
// verano no tiene un offset fijo, y un rango de meses puede cruzar el cambio.
function tzOffsetMinutes(date, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date)
  const p = {}
  for (const { type, value } of parts) p[type] = value
  // hour12:false devuelve '24' para la medianoche en algunas versiones de Node/ICU.
  const hour = p.hour === '24' ? '00' : p.hour
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +hour, +p.minute, +p.second)
  return Math.round((asUtc - date.getTime()) / 60000)
}

// Instante UTC de una hora de pared ("YYYY-MM-DD" + h/m/s/ms) en una timezone.
// Resuelve el offset en dos pasadas (el ajuste puede cruzar un cambio de horario de
// verano) y después se queda con el candidato que REALMENTE dice la hora pedida en esa
// zona. Los dos casos límite importan en zonas que cambian la hora a medianoche (Chile,
// Paraguay, Cuba), justo donde caen los bordes de un día:
//   - hora repetida (el reloj atrasa): se toma la primera vez que ocurre;
//   - hora inexistente (el reloj adelanta): se toma el primer instante que sí existe ese
//     día — si no, el día arrancaría antes de su medianoche y se solaparía con el anterior,
//     contando dos veces una hora de trabajo.
function zonedTimeToUtc(dateStr, tz, { h = 0, m = 0, s = 0, ms = 0 } = {}) {
  const [y, mo, d] = dateStr.split('-').map(Number)
  const naive = Date.UTC(y, mo - 1, d, h, m, s, ms)   // la hora local leída como si fuera UTC
  const off1 = tzOffsetMinutes(new Date(naive), tz)
  const c1   = new Date(naive - off1 * 60000)
  const off2 = tzOffsetMinutes(c1, tz)
  if (off2 === off1) return c1                        // caso normal: sin cambio de offset
  const c2 = new Date(naive - off2 * 60000)
  // La hora de pared de un instante `c` es la pedida si y solo si offset(c) == naive - c.
  const fits = c => tzOffsetMinutes(c, tz) === Math.round((naive - c.getTime()) / 60000)
  const ok1 = fits(c1), ok2 = fits(c2)
  if (ok1 && ok2) return new Date(Math.min(c1.getTime(), c2.getTime()))
  if (ok1) return c1
  if (ok2) return c2
  return new Date(Math.max(c1.getTime(), c2.getTime()))
}

// Filtra por completedAt usando el timezone del workspace: el rango abarca el día local
// completo, de 00:00:00.000 a 23:59:59.999. Devuelve { gte?, lte? } listo para un where
// de Prisma sobre un campo DateTime. Cada borde se resuelve por separado, así un rango
// abierto de un solo lado funciona (antes, sin `from`, el `lte` salía Invalid Date).
//
// La versión anterior intentaba derivar un offset fijo comparando `${from}T12:00:00Z`
// contra la fecha local de ESE MISMO instante: dos valores idénticos por construcción en
// toda zona donde el mediodía UTC cae en la misma fecha local, así que el offset salía 0
// y el rango terminaba siendo el día UTC. En ART (UTC-3) eso atribuía lo completado entre
// las 21:00 y las 23:59 al día siguiente, y en la pestaña Horas del proyecto el trabajo
// de la noche del último día del mes se perdía de los dos meses (quedaba fuera del rango
// de la query, y el bucketing por `monthStringInTz` no tenía dónde ponerlo).
function buildCompletedAtWhere(from, to, tz = DEFAULT_TZ) {
  const range = {}
  if (from) range.gte = zonedTimeToUtc(from, tz)
  if (to)   range.lte = zonedTimeToUtc(to, tz, { h: 23, m: 59, s: 59, ms: 999 })
  return range
}

// Mes "YYYY-MM" de una fecha, en la timezone dada.
function monthStringInTz(date, tz = DEFAULT_TZ) {
  return new Date(date).toLocaleDateString('en-CA', { timeZone: tz }).slice(0, 7)
}

// ─── Minutos trabajados de una tarea: la única fórmula ───────────────────
// (Fase 5 de la auditoría, dic 2026.) Antes había cuatro: Reportes/Productividad/
// informe mensual (inicio → fin − pausas, tope 8 h por TODA la tarea), tiempo real
// (sesiones sin tope), Dashboard (inicio → fin − pausas sin tope) y el email
// semanal. Con el tope por tarea, 6 h por día durante 3 días daban 8 h.
//
// Regla (decisión del dueño):
// - `minutesOverride` (duración editada a mano) manda siempre en una completada.
// - Lo completado desde SESSION_RULE_FROM (1/12/2026 00:00 ART) suma sus sesiones
//   (TaskSession), con tope de SESSION_CAP_MINUTES (10 h) por sesión — una sesión
//   olvidada abierta no infla la tarea —, salvo que la persona la haya revisado
//   (`reviewedAt`, aviso "quedó corriendo"): esa cuenta tal cual. La sesión abierta
//   cuenta hasta ahora solo si la tarea está EN CURSO.
// - Lo completado ANTES sigue con la fórmula vieja (los meses cerrados no se
//   recalculan, decisión del dueño), igual que una tarea sin sesiones.
// Los minutos van al día/mes en que se completó la tarea (no se reparten por
// período): así un mes cerrado nunca recibe minutos nuevos.
//
// Para que aplique, la consulta tiene que traer `sessions: SESSIONS_SELECT`
// (además de startedAt, completedAt, pausedMinutes, minutesOverride y status si
// la tarea puede estar en curso). Sin sesiones cae a la fórmula vieja.
const SESSION_RULE_FROM = new Date('2026-12-01T03:00:00.000Z')
const SESSION_CAP_MINUTES = 600
const LEGACY_TASK_CAP_MINUTES = 480
const SESSIONS_SELECT = { select: { startedAt: true, endedAt: true, reviewedAt: true } }

/** Minutos de una sesión, con el tope si no fue revisada. `running`: la tarea está en curso. */
function sessionMinutes(session, { now = Date.now(), running = false } = {}) {
  const start = new Date(session.startedAt).getTime()
  const end = session.endedAt ? new Date(session.endedAt).getTime() : (running ? now : null)
  if (end == null) return 0 // abierta en una tarea que no está en curso: no cuenta
  const mins = Math.max(0, (end - start) / 60000)
  return session.reviewedAt ? mins : Math.min(SESSION_CAP_MINUTES, mins)
}

function usesSessionRule(t) {
  if (!Array.isArray(t.sessions) || t.sessions.length === 0) return false
  return !t.completedAt || new Date(t.completedAt) >= SESSION_RULE_FROM
}

function legacyMins(t, now) {
  if (t.startedAt && t.completedAt) {
    const raw = Math.round((new Date(t.completedAt) - new Date(t.startedAt)) / 60000)
    return Math.min(LEGACY_TASK_CAP_MINUTES, Math.max(0, raw - (t.pausedMinutes || 0)))
  }
  // En curso o pausada sin sesiones (datos viejos): hasta ahora o hasta la pausa.
  if (t.startedAt && t.status && t.status !== 'PENDING' && t.status !== 'COMPLETED') {
    const end = (t.status === 'PAUSED' || t.status === 'BLOCKED') && t.pausedAt ? new Date(t.pausedAt).getTime() : now
    return Math.max(0, Math.round((end - new Date(t.startedAt).getTime()) / 60000) - (t.pausedMinutes || 0))
  }
  return 0
}

/**
 * Minutos trabajados de una tarea (completada o no). Es la única fórmula: la usan
 * Reportes, Productividad, el informe mensual, el tiempo real, el email semanal y
 * el Dashboard (vía `workedMinutes` en las respuestas). Ver la regla arriba.
 */
function taskMins(t, now = Date.now()) {
  // La duración editada manda en una completada (si la tarea se reabrió, el
  // contador en vivo vuelve a las sesiones). Sin `status` en el select, la
  // consulta ya es de completadas.
  if (t.minutesOverride != null && (!t.status || t.status === 'COMPLETED')) return t.minutesOverride
  if (usesSessionRule(t)) {
    const running = t.status === 'IN_PROGRESS'
    return Math.round(t.sessions.reduce((sum, s) => sum + sessionMinutes(s, { now, running }), 0))
  }
  return legacyMins(t, now)
}

function fmtMins(m) {
  const h = Math.floor(m / 60)
  const min = m % 60
  return h > 0 ? `${h}h${min > 0 ? min + 'm' : ''}` : `${min}m`
}

module.exports = {
  tzOffsetStr, tzOffsetMinutes, zonedTimeToUtc,
  getNWeeksAgoMonday, getProductivityPeriod, daysAgo, taskMins, fmtMins,
  sessionMinutes, SESSIONS_SELECT, SESSION_RULE_FROM, SESSION_CAP_MINUTES,
  legacyMins, // solo para scripts/compare-worked-minutes.js (comparar la fórmula vieja con la nueva)
  addDays, businessDaysBetween, buildCompletedAtWhere, monthStringInTz, daysBetweenInclusive,
}
