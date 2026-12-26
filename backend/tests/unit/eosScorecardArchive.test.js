jest.mock('../../src/lib/prisma', () => ({
  $transaction: jest.fn(ops => Promise.all(ops)),
  workspace: { findUnique: jest.fn() },
  scorecardMetric: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  scorecardEntry: { upsert: jest.fn() },
}))
jest.mock('../../src/services/eosAutoScorecard.service', () => ({
  computeAutoScorecardYear: jest.fn(), computeCurrentMonthStatus: jest.fn(),
}))

const prisma = require('../../src/lib/prisma')
const { updateMetric, upsertEntry, getAutoScorecard } = require('../../src/controllers/eosScorecard.controller')
const { setupScorecardQ1 } = require('../../scripts/setup-scorecard-q1')

const run = async (handler, req) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this } }
  const next = jest.fn()
  await handler({ workspace: { id: 1 }, params: {}, query: {}, body: {}, ...req }, res, next)
  expect(next).not.toHaveBeenCalled()
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.scorecardMetric.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }))
})

describe('archivar una métrica', () => {
  it('archiva y restaura, también una automática', async () => {
    prisma.scorecardMetric.findFirst.mockResolvedValue({ id: 5, autoKey: 'tardanzas', archivedAt: null })
    const a = await run(updateMetric, { params: { id: '5' }, body: { archived: true } })
    expect(a.body.archivedAt).toBeInstanceOf(Date)
    const b = await run(updateMetric, { params: { id: '5' }, body: { archived: false } })
    expect(b.body.archivedAt).toBeNull()
  })

  it('editar otra cosa no toca el archivado, y un valor que no es booleano da 400', async () => {
    prisma.scorecardMetric.findFirst.mockResolvedValue({ id: 5, autoKey: null, archivedAt: null })
    await run(updateMetric, { params: { id: '5' }, body: { goal: 3 } })
    expect(prisma.scorecardMetric.update.mock.calls[0][0].data).toEqual({ goal: 3 })
    expect((await run(updateMetric, { params: { id: '5' }, body: { archived: 'false' } })).statusCode).toBe(400)
  })

  it('no acepta valores estando archivada', async () => {
    prisma.scorecardMetric.findFirst.mockResolvedValue({ id: 5, autoKey: null, archivedAt: new Date() })
    const res = await run(upsertEntry, { params: { id: '5', period: '2026-W50' }, body: { value: 1 } })
    expect(res.statusCode).toBe(400)
    expect(prisma.scorecardEntry.upsert).not.toHaveBeenCalled()
  })

  it('las automáticas archivadas no se calculan', async () => {
    prisma.scorecardMetric.findMany.mockResolvedValue([])
    await run(getAutoScorecard, { query: { year: '2026' } })
    expect(prisma.scorecardMetric.findMany.mock.calls[0][0].where).toMatchObject({ archivedAt: null })
  })
})

describe('setup-scorecard-q1', () => {
  const log = () => {}
  const current = [
    ...['tardanzas', 'ocupacion', 'tareas_completadas', 'delta_horas', 'faltas', 'propuestas_enviadas'].map((autoKey, i) => ({ id: i + 1, autoKey, name: autoKey, order: i, archivedAt: null })),
    { id: 11, autoKey: null, name: 'Beneficio por Persona', frequency: 'monthly', order: 7, archivedAt: null },
    { id: 16, autoKey: null, name: 'Total inversión', frequency: 'monthly', order: 8, archivedAt: null },
  ]
  beforeEach(() => {
    prisma.workspace.findUnique.mockResolvedValue({ id: 1 })
    prisma.scorecardMetric.findMany.mockResolvedValue(current)
  })

  it('suma 6, archiva 6 y no toca faltas ni propuestas', async () => {
    const r = await setupScorecardQ1({ apply: true, log })
    expect(r.added).toHaveLength(6)
    expect(r.missing).toEqual([])
    expect(prisma.scorecardMetric.update.mock.calls.map(c => c[0].where.id).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 11, 16])
    expect(prisma.scorecardMetric.create.mock.calls.map(c => c[0].data)).toContainEqual(expect.objectContaining({ name: 'Margen de ganancia (%)', frequency: 'monthly', goal: 15, unit: '%' }))
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('en dry-run no ejecuta la transacción', async () => {
    await setupScorecardQ1({ log })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
