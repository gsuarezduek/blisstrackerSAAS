/**
 * Auditoría 5.5 — comparar la fórmula vieja de minutos trabajados con la nueva.
 *
 * Solo lectura. Para las tareas completadas en un mes (por defecto, el último
 * cerrado), calcula las horas por persona y por proyecto con:
 *   - vieja: inicio → fin − pausas, tope de 8 h por TODA la tarea (lo que usaban
 *     Reportes, Productividad y el informe mensual hasta noviembre de 2026);
 *   - nueva: suma de sesiones con tope de 10 h por sesión (la regla desde el
 *     1/12/2026, `taskMins` de lib/timeMetrics.js).
 * La duración editada a mano manda en las dos. Una tarea sin sesiones da lo mismo
 * en las dos (la nueva cae a la vieja). No cambia nada: los meses cerrados quedan
 * como se informaron; esto es para ver qué habría cambiado.
 *
 * Correrlo DESPUÉS de scripts/repair-hanging-sessions.js y contra una COPIA de la
 * base, nunca contra producción:
 *   DATABASE_URL=postgresql://... node scripts/compare-worked-minutes.js [--month=2026-11] [--top=15]
 */
const prisma = require('../src/lib/prisma')
const { legacyMins, sessionMinutes, zonedTimeToUtc } = require('../src/lib/timeMetrics')

const TZ = 'America/Argentina/Buenos_Aires'

function oldMinutes(t) {
  if (t.minutesOverride != null) return t.minutesOverride
  return legacyMins(t, Date.now())
}

function newMinutes(t) {
  if (t.minutesOverride != null) return t.minutesOverride
  if (!t.sessions?.length) return legacyMins(t, Date.now())
  return Math.round(t.sessions.reduce((sum, s) => sum + sessionMinutes(s), 0))
}

/** Agrupa por persona y por proyecto: { byPerson, byProject, totals }. Minutos. */
function compareTasks(tasks) {
  const byPerson = new Map()
  const byProject = new Map()
  const totals = { tareas: 0, sinSesiones: 0, vieja: 0, nueva: 0 }
  const add = (map, key, o, n) => {
    const row = map.get(key) ?? { nombre: key, tareas: 0, vieja: 0, nueva: 0 }
    row.tareas++; row.vieja += o; row.nueva += n
    map.set(key, row)
  }
  for (const t of tasks) {
    const o = oldMinutes(t)
    const n = newMinutes(t)
    totals.tareas++; totals.vieja += o; totals.nueva += n
    if (!t.sessions?.length) totals.sinSesiones++
    const who = t.isAgentTask ? `${t.user?.name ?? '?'} (agente)` : (t.user?.name ?? `#${t.userId}`)
    add(byPerson, who, o, n)
    add(byProject, t.project?.name ?? '(sin proyecto)', o, n)
  }
  const sorted = map => [...map.values()]
    .map(r => ({ ...r, diferencia: r.nueva - r.vieja }))
    .sort((a, b) => Math.abs(b.diferencia) - Math.abs(a.diferencia))
  return { byPerson: sorted(byPerson), byProject: sorted(byProject), totals }
}

function lastClosedMonth(now = new Date()) {
  const art = new Date(now.getTime() - 3 * 3600 * 1000)
  const d = new Date(Date.UTC(art.getUTCFullYear(), art.getUTCMonth() - 1, 1))
  return d.toISOString().slice(0, 7)
}

const hours = m => Math.round(m / 6) / 10
const asHours = rows => rows.map(r => ({
  nombre: r.nombre, tareas: r.tareas, 'horas vieja': hours(r.vieja), 'horas nueva': hours(r.nueva), diferencia: hours(r.diferencia),
}))

async function main() {
  const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
  const month = arg('month') || lastClosedMonth()
  const top = Number(arg('top')) || 15
  const [y, m] = month.split('-').map(Number)
  const from = zonedTimeToUtc(`${month}-01`, TZ)
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  const to = zonedTimeToUtc(next, TZ)
  const host = (() => { try { return new URL(process.env.DATABASE_URL).host } catch { return '?' } })()
  console.log(`Base: ${host} — tareas completadas en ${month} (hora de Buenos Aires). Solo lectura.\n`)

  const tasks = await prisma.task.findMany({
    where: { status: 'COMPLETED', completedAt: { gte: from, lt: to } },
    select: {
      id: true, userId: true, isAgentTask: true, status: true, startedAt: true, completedAt: true,
      pausedAt: true, pausedMinutes: true, minutesOverride: true,
      user: { select: { name: true } }, project: { select: { name: true } },
      sessions: { select: { startedAt: true, endedAt: true, reviewedAt: true } },
    },
  })
  const { byPerson, byProject, totals } = compareTasks(tasks)
  console.log(`Tareas: ${totals.tareas} (${totals.sinSesiones} sin sesiones, dan igual en las dos).`)
  console.log(`Total: ${hours(totals.vieja)} h con la vieja, ${hours(totals.nueva)} h con la nueva (${hours(totals.nueva - totals.vieja)} h).\n`)
  console.log(`Personas con más diferencia (top ${top}):`)
  console.table(asHours(byPerson.slice(0, top)))
  console.log(`Proyectos con más diferencia (top ${top}):`)
  console.table(asHours(byProject.slice(0, top)))
}

if (require.main === module) {
  main().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => prisma.$disconnect())
}

module.exports = { compareTasks, oldMinutes, newMinutes, lastClosedMonth }
