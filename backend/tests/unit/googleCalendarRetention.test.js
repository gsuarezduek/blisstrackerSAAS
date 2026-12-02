// Google Calendar: desconectar y no guardar de más (services/googleCalendarRetention.service.js):
//  - desconectar borra la copia de eventos de Google y desvincula las reuniones
//    empujadas (sin borrarlas), en la misma transacción que la conexión;
//  - revoca vía releaseGoogleConnections (que decide si es el último uso);
//  - sin conexión igual limpia la copia que hubiera quedado;
//  - conexiones caídas hace más de 30 días se sueltan; las de 29 días, no.
jest.mock('../../src/lib/prisma', () => ({
  googleCalendarConnection: { findUnique: jest.fn(), findMany: jest.fn() },
  externalCalendar:         { deleteMany: jest.fn(), findMany: jest.fn() },
  externalCalendarEvent:    { deleteMany: jest.fn() },
  calendarEvent:            { updateMany: jest.fn() },
  calendarEventRecurrence:  { updateMany: jest.fn() },
}))
jest.mock('../../src/services/googleRevoke.service', () => ({ releaseGoogleConnections: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { releaseGoogleConnections } = require('../../src/services/googleRevoke.service')
const { releaseCalendarConnection, purgeStaleCalendarConnections } = require('../../src/services/googleCalendarRetention.service')

const NOW = new Date('2026-12-10T12:00:00Z').getTime()
const DAY = 24 * 60 * 60 * 1000

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] })
  releaseGoogleConnections.mockImplementation(async ({ inTx }) => { if (inTx) await inTx(prisma); return { revoked: 1, stillConnectedIn: [] } })
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { jest.useRealTimers(); console.log.mockRestore() })

describe('releaseCalendarConnection', () => {
  it('borra la copia, desvincula las reuniones empujadas y suelta la conexión (revocando si era la última)', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue({ id: 5 })
    const viewer = { workspaceId: 1, userId: 3 }

    const r = await releaseCalendarConnection({ userId: 3, workspaceId: 1, viewer })

    expect(r).toEqual({ released: true, revoked: true, stillConnectedIn: [] })
    expect(releaseGoogleConnections).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: [5], viewer }))
    expect(prisma.externalCalendar.deleteMany).toHaveBeenCalledWith({ where: { userId: 3, workspaceId: 1, source: 'google' } })
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { workspaceId: 1, organizerId: 3, googleEventId: { not: null } }, data: { googleEventId: null },
    })
    expect(prisma.calendarEventRecurrence.updateMany).toHaveBeenCalledWith({
      where: { workspaceId: 1, organizerId: 3, googleEventId: { not: null } }, data: { googleEventId: null, googleStartDate: null },
    })
  })

  it('sin conexión igual limpia la copia que hubiera quedado, sin ir a Google', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue(null)
    await expect(releaseCalendarConnection({ userId: 3, workspaceId: 1 })).resolves.toEqual({ released: false })
    expect(releaseGoogleConnections).not.toHaveBeenCalled()
    expect(prisma.externalCalendar.deleteMany).toHaveBeenCalled()
  })
})

describe('purgeStaleCalendarConnections', () => {
  it('suelta las caídas hace más de 30 días (el corte va en la query)', async () => {
    prisma.googleCalendarConnection.findMany.mockResolvedValue([{ userId: 3, workspaceId: 1 }])
    prisma.googleCalendarConnection.findUnique.mockResolvedValue({ id: 5 })

    const r = await purgeStaleCalendarConnections()

    expect(prisma.googleCalendarConnection.findMany).toHaveBeenCalledWith({
      where: { status: { not: 'active' }, needsReconnectSince: { lt: new Date(NOW - 30 * DAY) } },
      select: { userId: true, workspaceId: true },
    })
    expect(r.released).toBe(1)
    expect(releaseGoogleConnections).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: [5] }))
  })
})
