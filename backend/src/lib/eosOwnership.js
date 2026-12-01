// Lo que una persona tiene A CARGO en EOS: rocas, asuntos y to-dos abiertos, métricas
// del Scorecard y puestos del organigrama. Criterio único para dos usos que tienen que
// coincidir: el diálogo de desactivar (que lo lista) y la desactivación (que lo pasa a
// otra persona o lo deja sin responsable).
//
// Por qué existe: desactivar a alguien reasignaba sus tareas pero no tocaba EOS. Como
// las pantallas de EOS resuelven el responsable contra los miembros ACTIVOS, lo de quien
// se fue quedaba como "sin responsable" sin que nadie lo decidiera ni lo notara.
//
// Solo lo ABIERTO cambia de manos. Lo cerrado (rocas completas, asuntos resueltos,
// to-dos hechos) es historial y conserva a quien lo hizo. Lo viejo que quedó sin cerrar
// (la roca de un trimestre pasado, el to-do de una semana pasada) tampoco: ninguna
// pantalla de EOS lo vuelve a mostrar, así que reasignarlo no cambia nada.
const prisma = require('./prisma')
const { todayString } = require('../utils/dates')
const { isoWeekPeriodOf } = require('../services/eosAutoScorecard.service')

// "YYYY-Qn" y "YYYY-Www" (semana con dos dígitos) ordenan bien como texto, así que
// "desde el actual en adelante" es un `gte` de strings.
function currentPeriods(tz) {
  const today = todayString(tz)
  const [y, m] = today.split('-').map(Number)
  return { quarter: `${y}-Q${Math.ceil(m / 3)}`, week: isoWeekPeriodOf(today) }
}

function ownershipWhere(workspaceId, userId, tz) {
  const { quarter, week } = currentPeriods(tz)
  return {
    rocks:   { workspaceId, ownerId: userId, status: { not: 'complete' }, quarter: { gte: quarter } },
    issues:  { workspaceId, ownerId: userId, status: 'open' },
    todos:   { workspaceId, ownerId: userId, done: false, week: { gte: week } },
    metrics: { workspaceId, ownerId: userId },
    seats:   { workspaceId, userId },
  }
}

// Lista para el diálogo: { rocks, issues, todos, metrics, seats }, cada ítem { id, title }.
async function listEosOwnership(workspaceId, userId, tz) {
  const w = ownershipWhere(workspaceId, userId, tz)
  const [rocks, issues, todos, metrics, seats] = await Promise.all([
    prisma.eOSRock.findMany({ where: w.rocks, select: { id: true, title: true, quarter: true }, orderBy: { quarter: 'asc' } }),
    prisma.eOSIssue.findMany({ where: w.issues, select: { id: true, title: true } }),
    prisma.eOSTodo.findMany({ where: w.todos, select: { id: true, title: true, week: true }, orderBy: { week: 'asc' } }),
    prisma.scorecardMetric.findMany({ where: w.metrics, select: { id: true, name: true } }),
    prisma.accountabilityNode.findMany({ where: w.seats, select: { id: true, seat: true } }),
  ])
  return {
    rocks,
    issues,
    todos,
    metrics: metrics.map(m => ({ id: m.id, title: m.name })),
    seats:   seats.map(s => ({ id: s.id, title: s.seat })),
  }
}

// Pasa todo lo abierto a `toUserId`, o lo deja sin responsable con `null` (un puesto
// sin persona queda vacante). Recibe el cliente de la transacción de la desactivación.
async function reassignEosOwnership(tx, workspaceId, userId, toUserId, tz) {
  const w = ownershipWhere(workspaceId, userId, tz)
  const to = toUserId ?? null
  // En serie y no con Promise.all: corre dentro de una transacción interactiva, que
  // usa una sola conexión.
  await tx.eOSRock.updateMany({ where: w.rocks, data: { ownerId: to } })
  await tx.eOSIssue.updateMany({ where: w.issues, data: { ownerId: to } })
  await tx.eOSTodo.updateMany({ where: w.todos, data: { ownerId: to } })
  await tx.scorecardMetric.updateMany({ where: w.metrics, data: { ownerId: to } })
  await tx.accountabilityNode.updateMany({ where: w.seats, data: { userId: to } })
}

const eosOwnershipCount = o => Object.values(o).reduce((a, list) => a + list.length, 0)

module.exports = { listEosOwnership, reassignEosOwnership, eosOwnershipCount, ownershipWhere }
