const prisma = require('../lib/prisma')
const { releaseGoogleConnections } = require('./googleRevoke.service')

// ─── Google Calendar: desconectar y no guardar de más ───────────────────────
//
// Lo que se guarda de Google Calendar es una COPIA: la ventana de eventos de la
// persona (ExternalCalendar source 'google' + ExternalCalendarEvent) y el id del
// evento espejo en las reuniones que empujamos (googleEventId). Borrarla no pierde
// nada: los eventos siguen en Google y vuelven a traerse al reconectar. Las
// reuniones de BlissTracker NUNCA se borran, ni acá ni en Google.
//
// Cuándo se borra:
//   - Al desconectar (o al dar de baja a la persona del workspace): todo, ya.
//   - Al caerse la conexión: la copia de eventos, ya (googleCalendarToken.service#
//     markNeedsReconnect) — no se muestran eventos de una autorización que no anda.
//   - Si sigue caída 30 días: la conexión entera (purgeStaleCalendarConnections).

const STALE_DAYS = 30

/**
 * Suelta la conexión de Google Calendar de una persona en un workspace: borra la
 * copia de sus eventos, desvincula las reuniones empujadas (sin tocarlas en
 * Google) y borra la conexión; revoca en Google solo si esa cuenta no sigue
 * conectada en otro lado de BlissTracker.
 * @returns {Promise<{ released: boolean, revoked?: boolean, stillConnectedIn?: string[] }>}
 */
async function releaseCalendarConnection({ userId, workspaceId, viewer = null }) {
  const connection = await prisma.googleCalendarConnection.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { id: true },
  })
  if (!connection) {
    // Sin conexión igual puede haber quedado la copia (p. ej. de antes de este cambio).
    await deleteLocalCalendarData(prisma, { userId, workspaceId })
    return { released: false }
  }
  const r = await releaseGoogleConnections({
    calendarIds: [connection.id],
    viewer,
    inTx: (tx) => deleteLocalCalendarData(tx, { userId, workspaceId }),
  })
  return { released: true, revoked: r.revoked > 0, stillConnectedIn: r.stillConnectedIn }
}

async function deleteLocalCalendarData(db, { userId, workspaceId }) {
  // ExternalCalendarEvent cae por cascade (onDelete: Cascade a ExternalCalendar).
  await db.externalCalendar.deleteMany({ where: { userId, workspaceId, source: 'google' } })
  await db.calendarEvent.updateMany({
    where: { workspaceId, organizerId: userId, googleEventId: { not: null } },
    data:  { googleEventId: null },
  })
  await db.calendarEventRecurrence.updateMany({
    where: { workspaceId, organizerId: userId, googleEventId: { not: null } },
    data:  { googleEventId: null, googleStartDate: null },
  })
}

/** La copia de eventos de una conexión que se acaba de caer (no la conexión). */
async function deleteCachedGoogleEvents({ userId, workspaceId }) {
  const cals = await prisma.externalCalendar.findMany({ where: { userId, workspaceId, source: 'google' }, select: { id: true } })
  if (!cals.length) return 0
  const { count } = await prisma.externalCalendarEvent.deleteMany({ where: { calendarId: { in: cals.map(c => c.id) } } })
  return count
}

/** Cron diario: conexiones caídas hace más de 30 días → se sueltan del todo. */
async function purgeStaleCalendarConnections() {
  const cutoff = new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000)
  const stale = await prisma.googleCalendarConnection.findMany({
    where:  { status: { not: 'active' }, needsReconnectSince: { lt: cutoff } },
    select: { userId: true, workspaceId: true },
  })
  let released = 0
  for (const c of stale) {
    try {
      await releaseCalendarConnection(c)
      released++
    } catch (err) {
      console.error(`[CalendarRetention] No se pudo soltar la conexión de ${c.userId}/${c.workspaceId}: ${err.message}`)
    }
  }
  if (stale.length) console.log(`[CalendarRetention] ${released}/${stale.length} conexiones caídas hace más de ${STALE_DAYS} días, borradas.`)
  return { released }
}

module.exports = { releaseCalendarConnection, deleteCachedGoogleEvents, purgeStaleCalendarConnections, STALE_DAYS }
