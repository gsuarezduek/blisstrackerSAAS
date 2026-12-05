// Programadas del Dashboard: las futureTasks de GET /workdays/today tienen que traer
// la regla de su serie (tarea recurrente o reunión recurrente del Calendario) — el
// frontend agrupa con eso cada serie en una sola fila (groupFutureTasks). Hay DOS
// consultas que arman las futureTasks: la propia (getOrCreateToday) y la ajena
// (getForeignToday, admin mirando a otra persona). La primera versión del cambio
// tocó solo la ajena y el Dashboard de cada uno siguió mostrando una fila por fecha.

jest.mock('../../src/lib/prisma', () => ({
  workDay:         { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  task:            { findMany: jest.fn() },
}))
jest.mock('../../src/services/recurrence.service', () => ({ materializeForUser: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { getOrCreateToday } = require('../../src/controllers/workdays.controller')

const WORKDAY = { id: 9, userId: 1, workspaceId: 1, date: '2026-12-05', endedAt: null }

function run(req) {
  const res = { json: jest.fn(), status: jest.fn(() => res) }
  const next = jest.fn()
  return getOrCreateToday(req, res, next).then(() => ({ res, next }))
}

// La llamada a task.findMany cuyo where filtra scheduledFor > hoy.
function futureCall() {
  return prisma.task.findMany.mock.calls.map(c => c[0]).find(a => a.where?.scheduledFor?.gt)
}

function expectSeriesRule(include) {
  expect(include.recurrence).toEqual(expect.objectContaining({ select: expect.objectContaining({ frequency: true, weekdays: true }) }))
  expect(include.calendarEventParticipant.select.event.select).toEqual(
    expect.objectContaining({ recurrenceId: true, recurrence: expect.any(Object) }),
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.task.findMany.mockResolvedValue([])
  prisma.workDay.findUnique.mockResolvedValue(WORKDAY)
})

test('el Dashboard propio pide la regla de la serie en las programadas', async () => {
  const { next } = await run({ workspace: { id: 1, timezone: 'America/Argentina/Buenos_Aires' }, user: { userId: 1 }, query: {} })
  expect(next).not.toHaveBeenCalled()
  expectSeriesRule(futureCall().include)
})

test('la vista de otra persona (admin) también', async () => {
  prisma.workspaceMember.findUnique.mockResolvedValue({ userId: 2 })
  const { next } = await run({
    workspace: { id: 1, timezone: 'America/Argentina/Buenos_Aires' },
    user: { userId: 1 }, workspaceMember: { role: 'admin' }, query: { userId: '2' },
  })
  expect(next).not.toHaveBeenCalled()
  expectSeriesRule(futureCall().include)
})
