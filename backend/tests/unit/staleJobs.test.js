jest.mock('../../src/lib/prisma', () => {
  const models = {}
  return new Proxy(models, {
    get: (t, k) => (t[k] ||= { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }),
  })
})

const prisma = require('../../src/lib/prisma')
const { sweepStaleJobs, STALE_JOB_MODELS, STALE_MSG } = require('../../src/lib/staleJobs')

const logger = { log: jest.fn(), error: jest.fn() }
const NOW = new Date('2026-12-26T12:00:00Z')

beforeEach(() => {
  jest.clearAllMocks()
  for (const { model } of STALE_JOB_MODELS) prisma[model].updateMany.mockResolvedValue({ count: 0 })
})

describe('sweepStaleJobs', () => {
  test('pasa a error solo lo que no tuvo novedad pasado el umbral', async () => {
    await sweepStaleJobs({ now: NOW, logger })
    const [{ where, data }] = prisma.geoAudit.updateMany.mock.calls[0]
    expect(where.status).toEqual({ in: ['pending', 'running'] })
    expect(where.updatedAt.lt).toEqual(new Date(NOW.getTime() - 30 * 60 * 1000))
    expect(data).toEqual({ status: 'failed', errorMsg: STALE_MSG })
  })

  test('cada modelo usa su estado de error y su campo de fecha', async () => {
    await sweepStaleJobs({ now: NOW, logger })
    const ps = prisma.pageSpeedResult.updateMany.mock.calls[0][0]
    expect(ps.where.createdAt).toBeDefined()
    expect(ps.where.status).toEqual({ in: ['running'] })
    expect(ps.data.status).toBe('error')

    const mr = prisma.marketingRefreshJob.updateMany.mock.calls[0][0]
    expect(mr.where.startedAt.lt).toEqual(new Date(NOW.getTime() - 3 * 60 * 60 * 1000))
    expect(mr.data).toEqual({ status: 'failed', errorMsg: STALE_MSG, finishedAt: NOW })
  })

  test('recorre todos los modelos y devuelve solo los que barrió', async () => {
    prisma.leadResearch.updateMany.mockResolvedValue({ count: 2 })
    prisma.backlinkJob.updateMany.mockResolvedValue({ count: 1 })
    const swept = await sweepStaleJobs({ now: NOW, logger })
    for (const { model } of STALE_JOB_MODELS) expect(prisma[model].updateMany).toHaveBeenCalledTimes(1)
    expect(swept).toEqual({ leadResearch: 2, backlinkJob: 1 })
    expect(logger.log).toHaveBeenCalled()
  })

  test('un modelo que falla no frena a los demás', async () => {
    prisma.geoAudit.updateMany.mockRejectedValue(new Error('boom'))
    prisma.contentGap.updateMany.mockResolvedValue({ count: 3 })
    const swept = await sweepStaleJobs({ now: NOW, logger })
    expect(swept).toEqual({ contentGap: 3 })
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('geoAudit'))
  })

  test('sin nada colgado no loguea', async () => {
    await sweepStaleJobs({ now: NOW, logger })
    expect(logger.log).not.toHaveBeenCalled()
  })
})
