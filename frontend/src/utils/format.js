// Formato de moneda del módulo Finanzas (es-AR). `amount` acepta string
// (Decimal de Prisma serializado) o number — nunca se usa para aritmética acá,
// solo para pintar, por eso el Number() final es seguro. ARS/USD se muestran
// SIN centavos, redondeados al entero ("$ 1.234.568"): en saldos, totales y
// listados los centavos son ruido. Lo que es un comprobante fiscal (el monto de
// una factura, el Libro IVA) pide `{ cents: true }` para coincidir con el PDF y
// con ARCA ("$ 1.234.567,50"). BTC muestra siempre hasta 8 decimales
// recortando ceros finales ("₿ 0,0125"). No reemplaza al `fmtMoney` propio de
// Ventas/Billing (formatos distintos para esos módulos), es específico de Finanzas.
const FINANCE_CURRENCY_META = {
  ARS: { prefix: '$ ',   decimals: 2 },
  USD: { prefix: 'US$ ', decimals: 2 },
  BTC: { prefix: '₿ ',   decimals: 8, trim: true },
}

export function fmtMoney(amount, currency = 'ARS', { cents = false } = {}) {
  if (amount == null || amount === '') return '—'
  let n = Number(amount)
  if (Number.isNaN(n)) return '—'
  const meta = FINANCE_CURRENCY_META[currency] || { prefix: `${currency} `, decimals: 2 }
  if (meta.trim) {
    return `${meta.prefix}${n.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: meta.decimals })}`
  }
  const decimals = cents ? meta.decimals : 0
  // Sin centavos, -0,40 no tiene que verse "$ -0".
  if (!cents) n = Math.round(n) || 0
  return `${meta.prefix}${n.toLocaleString('es-AR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`
}

export function fmtMins(mins) {
  if (!mins || mins === 0) return '0m'
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

// Horas para las vistas que miden en horas y no en minutos (Productividad, ocupación):
// "6.1h" de una hora para arriba, "40m" abajo, "—" en cero. Unifica las tres copias
// locales idénticas que había en ProductivityTab, MyProductivity y AgentsBlock.
export function fmtHours(h) {
  if (h >= 1) return `${Math.round(h * 10) / 10}h`
  return h > 0 ? `${Math.round(h * 60)}m` : '—'
}

// Tiempo trabajado partido en sus dos mitades: lo que puso la persona y lo que pusieron
// sus agentes de IA. El tiempo de agente ES tiempo trabajado (se le informa al cliente y
// consume horas contratadas), pero internamente se muestra siempre separado — ver
// components/ui/WorkedTime.jsx y utils/budget.js.
export function workedSplit(personMinutes, agentMinutes) {
  const person = personMinutes || 0
  const agent  = agentMinutes || 0
  return { person, agent, total: person + agent, hasAgent: agent > 0 }
}

// ─── Minutos trabajados: la misma regla que el backend ───────────────────
// Espejo de `taskMins` de backend/src/lib/timeMetrics.js (Fase 5 de la auditoría):
// las dos tienen que dar lo mismo, y los tests usan los mismos casos
// (src/tests/utils/workedMinutes.test.js ↔ backend/tests/unit/workedMinutesRule.test.js).
// - La duración editada a mano manda en una completada.
// - Completada desde el 1/12/2026 (o no completada): suma de sesiones, con tope de
//   10 h por sesión salvo que la persona la haya revisado (`reviewedAt`); la
//   abierta cuenta hasta ahora solo si la tarea está en curso.
// - Completada antes (meses cerrados, no se recalculan) o sin sesiones: la fórmula
//   vieja, inicio → fin − pausas con tope de 8 h por tarea.
export const SESSION_RULE_FROM = new Date('2026-12-01T03:00:00.000Z')
export const SESSION_CAP_MINUTES = 600
const LEGACY_TASK_CAP_MINUTES = 480

function sessionSeconds(s, now, running) {
  const start = new Date(s.startedAt).getTime()
  const end = s.endedAt ? new Date(s.endedAt).getTime() : (running ? now : null)
  if (end == null) return 0 // abierta en una tarea que no está en curso: no cuenta
  const secs = Math.max(0, (end - start) / 1000)
  return s.reviewedAt ? secs : Math.min(SESSION_CAP_MINUTES * 60, secs)
}

function usesSessionRule(task) {
  if (!Array.isArray(task.sessions) || task.sessions.length === 0) return false
  return !task.completedAt || new Date(task.completedAt) >= SESSION_RULE_FROM
}

// Tiempo activo de una tarea en SEGUNDOS (el contador en vivo). Con sesiones, la regla
// de arriba; sin sesiones (datos viejos), ahora − startedAt − pausedMinutes.
export function activeSeconds(task, now = Date.now()) {
  // Completada: su duración de completada (con la duración editada, si la hay).
  if (task.status === 'COMPLETED') return (completedMinutes(task) ?? 0) * 60
  if (Array.isArray(task.sessions) && task.sessions.length > 0) return sessionsSeconds(task, now)
  return legacyActiveSeconds(task, now)
}

function sessionsSeconds(task, now = Date.now()) {
  const running = task.status === 'IN_PROGRESS'
  return task.sessions.reduce((sum, s) => sum + sessionSeconds(s, now, running), 0)
}

// Cálculo legacy (tareas sin sesiones registradas): ahora − startedAt − pausedMinutes.
function legacyActiveSeconds(task, now) {
  if (!task.startedAt) return 0
  const base = task.status === 'PAUSED' && task.pausedAt
    ? new Date(task.pausedAt).getTime() - new Date(task.startedAt).getTime()
    : now                               - new Date(task.startedAt).getTime()
  const secs = Math.max(0, base / 1000 - (task.pausedMinutes || 0) * 60)
  return task.status === 'IN_PROGRESS' ? Math.min(secs, SESSION_CAP_MINUTES * 60) : secs
}

// Minutos activos de una tarea (excluye tiempo pausado). Derivado de activeSeconds.
export function activeMinutes(task, now = Date.now()) {
  return Math.round(activeSeconds(task, now) / 60)
}

// Formatea una duración en segundos como "Xh Ym" / "Xm Ys" / "Xs" (ticker en vivo).
export function fmtDuration(secs) {
  const total = Math.max(0, Math.floor(secs))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

// Minutos de una tarea completada (null si no tiene con qué calcularse). Misma
// regla que `taskMins` del backend.
export function completedMinutes(task) {
  if (task.minutesOverride != null) return task.minutesOverride
  if (usesSessionRule(task)) return Math.round(sessionsSeconds({ ...task, status: 'COMPLETED' }) / 60)
  if (!task.startedAt || !task.completedAt) return null
  const raw = Math.round((new Date(task.completedAt) - new Date(task.startedAt)) / 60000)
  return Math.min(LEGACY_TASK_CAP_MINUTES, Math.max(0, raw - (task.pausedMinutes || 0)))
}

// Duration of a completed task as formatted string, or null
export function completedDuration(task) {
  const mins = completedMinutes(task)
  if (mins == null) return null
  return fmtMins(mins)
}

// Fecha de creación de una tarea para las filas de las listas: "hoy" / "ayer" /
// "12 oct" / "12 oct 2025" (el año solo si no es el actual). Zona ART, igual que el
// resto de las fechas cortas de tareas. Va acompañada de createdAtTitle() como tooltip.
const ART = 'America/Argentina/Buenos_Aires'
const dayKey = d => d.toLocaleDateString('en-CA', { timeZone: ART }) // "YYYY-MM-DD"

export function fmtCreatedAt(iso, now = new Date()) {
  if (!iso) return null
  const d = new Date(iso)
  const key = dayKey(d)
  if (key === dayKey(now)) return 'hoy'
  if (key === dayKey(new Date(now.getTime() - 86400000))) return 'ayer'
  const sameYear = key.slice(0, 4) === dayKey(now).slice(0, 4)
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: ART })
}

export function createdAtTitle(iso) {
  if (!iso) return undefined
  return `Creada el ${new Date(iso).toLocaleString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: ART })}`
}

// Fecha de publicación de la pieza de Contenido vinculada a una tarea (ContentPiece.scheduledDate,
// ya un string "YYYY-MM-DD" denormalizado en la zona del proyecto — se compara tal cual, sin pasar
// por Date/timezone, para no correrse de día). Devuelve:
//   label  — "hoy" / "mañana" / "en 2 días" / "28 oct"
//   text   — la frase completa para la tarjeta: "publica mañana", o "se publicaba el 28 oct" si ya pasó
//   urgent — publica hoy o ya pasó la fecha (rojo)
//   soon   — publica mañana o pasado (naranja): todavía hay margen, pero hay que agarrarla ya
export function fmtPublishDate(dateStr, now = new Date()) {
  if (!dateStr) return null
  const todayKey = dayKey(now)
  const days = Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${todayKey}T00:00:00Z`)) / 86400000)
  let label
  if (days === 0) label = 'hoy'
  else if (days === 1) label = 'mañana'
  else if (days === 2) label = 'en 2 días'
  else {
    const sameYear = dateStr.slice(0, 4) === todayKey.slice(0, 4)
    label = new Date(`${dateStr}T12:00:00`).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
  }
  const text = days < 0 ? `se publicaba el ${label}` : `publica ${label}`
  return { label, text, urgent: days <= 0, soon: days === 1 || days === 2 }
}

// Clases del link "Contenido · publica …" según la urgencia (TaskCard y NowCard).
export function publishToneClass(info) {
  if (info?.urgent) return 'text-red-600 dark:text-red-400 font-medium'
  if (info?.soon) return 'text-orange-600 dark:text-orange-400 font-medium'
  return 'text-sky-700 dark:text-sky-300'
}

// ── Fecha límite (Task.dueDate) ─────────────────────────────────────────────
// Para cuándo TIENE que estar una tarea — distinta de scheduledFor, que dice cuándo
// aparece. Mismo semáforo que la publicación de Contenido: rojo si vence hoy o ya
// venció, naranja si vence mañana o pasado. Criterio del backend en lib/taskDueDate.js.

const WEEKDAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

// Días entre hoy (zona ART) y una fecha "YYYY-MM-DD", comparando como fechas puras.
function daysFromToday(dateStr, now) {
  return Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${dayKey(now)}T00:00:00Z`)) / 86400000)
}

// Devuelve { days, text, urgent, soon } o null.
//   text — "vence hoy" / "vence mañana" / "vence en 2 días" / "vence el viernes" (dentro
//          de la semana) / "vence el 28 oct"; vencida: "venció ayer" / "venció hace 3
//          días" / "venció el 2 dic".
export function fmtDueDate(dateStr, now = new Date()) {
  if (!dateStr) return null
  const days = daysFromToday(dateStr, now)
  const sameYear = dateStr.slice(0, 4) === dayKey(now).slice(0, 4)
  const dateLabel = new Date(`${dateStr}T12:00:00`).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
  let text
  if (days === 0) text = 'vence hoy'
  else if (days === 1) text = 'vence mañana'
  else if (days === 2) text = 'vence en 2 días'
  else if (days > 2 && days < 7) text = `vence el ${WEEKDAY[new Date(`${dateStr}T12:00:00`).getDay()]}`
  else if (days >= 7) text = `vence el ${dateLabel}`
  else if (days === -1) text = 'venció ayer'
  else if (days > -7) text = `venció hace ${-days} días`
  else text = `venció el ${dateLabel}`
  return { days, text, urgent: days <= 0, soon: days === 1 || days === 2 }
}

// Clases del chip de fecha límite: rojo / naranja / gris (lo lejano no grita).
export function dueToneClass(info) {
  if (info?.urgent) return 'text-red-600 dark:text-red-400 font-medium'
  if (info?.soon) return 'text-orange-600 dark:text-orange-400 font-medium'
  return 'text-gray-500 dark:text-gray-400'
}

// Fecha límite EFECTIVA de una tarea: su dueDate, o la publicación de la pieza de
// Contenido vinculada (que funciona como vencimiento), la más próxima si tiene las dos.
// Es el criterio único que usan el orden "Por fecha límite", los puntos de las pestañas
// y el aviso del Backlog — una sola lógica de urgencia, no una por módulo.
export function effectiveDueDate(task) {
  const a = task?.dueDate || null
  const b = task?.contentPiece?.scheduledDate || null
  if (a && b) return a < b ? a : b
  return a || b
}

// "Hoy" en ART como "YYYY-MM-DD" (para el `min` de los <input type="date">).
export function todayYMD(now = new Date()) { return dayKey(now) }

// Atajos del selector de fecha límite: Hoy, Mañana, el viernes de esta semana (o el
// de la próxima si hoy ya es viernes o fin de semana) y el lunes que viene.
export function dueDateShortcuts(now = new Date()) {
  return shortcutsFromDay(dayKey(now))
}

// Lo mismo a partir de un "hoy" ya calculado ("YYYY-MM-DD"), p. ej. el de la zona del
// workspace (useWorkspaceToday) — lo usa la sección "Cuándo" de crear tarea.
export function shortcutsFromDay(today) {
  const add = n => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay() // 0=domingo
  const toFriday = dow < 5 ? 5 - dow : 12 - dow
  const toMonday = ((8 - dow) % 7) || 7
  return [
    { key: 'today', label: 'Hoy', value: today },
    { key: 'tomorrow', label: 'Mañana', value: add(1) },
    { key: 'friday', label: 'Viernes', value: add(toFriday) },
    { key: 'monday', label: 'Próx. lunes', value: add(toMonday) },
  ]
}

// Progreso del checklist de subtareas de una tarea: "2 de 4". Los ítems vienen en el
// taskInclude del backend (no hay contadores desnormalizados), así que el cálculo es
// local. Devuelve null si la tarea no tiene subtareas — el badge simplemente no se
// renderiza, igual que donde el include no trae `checklist`.
export function checklistProgress(task) {
  const items = task?.checklist
  if (!Array.isArray(items) || items.length === 0) return null
  const done = items.filter(i => i.done).length
  return { done, total: items.length, complete: done === items.length, label: `${done}/${items.length}` }
}

// Clases del badge de progreso: gris sin empezar, ámbar en curso, verde completo —
// mismo criterio de "el color dice el estado" que publishToneClass.
export function checklistToneClass(p) {
  if (!p) return ''
  if (p.complete) return 'text-green-700 dark:text-green-400 font-medium'
  if (p.done > 0) return 'text-amber-700 dark:text-amber-400 font-medium'
  return 'text-gray-500 dark:text-gray-400'
}

// Fracción de meses entre dos fechas "YYYY-MM-DD" (inclusive ambos extremos).
// Usa 30.4375 días/mes (365.25 / 12) para que la proporción sea estable.
export function monthsInRange(from, to) {
  if (!from || !to) return 1
  const d1 = new Date(`${from}T00:00:00Z`)
  const d2 = new Date(`${to}T00:00:00Z`)
  const days = Math.max(1, Math.round((d2 - d1) / 86400000) + 1)
  return days / 30.4375
}
