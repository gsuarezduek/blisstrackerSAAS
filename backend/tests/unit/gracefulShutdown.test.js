/**
 * Auditoría 8.1 — el cierre ordenado no se cuelga con un websocket abierto y corre
 * cada paso en orden, aunque alguno falle o se trabe.
 */
const http = require('http')
const { WebSocketServer, WebSocket } = require('ws')
const { createShutdown } = require('../../src/lib/gracefulShutdown')

const quiet = { log: () => {}, error: () => {} }

function fakeServer() {
  return { close: jest.fn((cb) => cb()), closeIdleConnections: jest.fn(), closeAllConnections: jest.fn() }
}

function deps(overrides = {}) {
  const order = []
  const step = (name) => jest.fn(async () => { order.push(name) })
  return {
    order,
    d: {
      server: fakeServer(),
      stopCrons: jest.fn(() => { order.push('crons') }),
      closeCollab: step('collab'),
      closeSockets: step('sockets'),
      releaseLeases: step('leases'),
      disconnectDb: step('db'),
      exit: jest.fn(),
      logger: quiet,
      ...overrides,
    },
  }
}

describe('createShutdown', () => {
  it('corre los pasos en orden y sale con el código pedido', async () => {
    const { d, order } = deps()
    d.server.close.mockImplementation((cb) => { order.push('http'); cb() })
    await createShutdown(d)('SIGTERM')
    expect(order).toEqual(['crons', 'collab', 'sockets', 'http', 'leases', 'db'])
    expect(d.exit).toHaveBeenCalledWith(0)
  })

  it('un paso que falla no frena a los siguientes', async () => {
    const { d, order } = deps({ closeCollab: jest.fn().mockRejectedValue(new Error('db caída')) })
    await createShutdown(d)('SIGTERM', 1)
    expect(order).toEqual(['crons', 'sockets', 'leases', 'db'])
    expect(d.exit).toHaveBeenCalledWith(1)
  })

  it('un paso trabado se abandona al vencer su tope', async () => {
    const { d, order } = deps({ closeSockets: jest.fn(() => new Promise(() => {})) })
    await createShutdown({ ...d, stepTimeoutMs: 20 })('SIGTERM')
    expect(order).toEqual(['crons', 'collab', 'leases', 'db'])
    expect(d.exit).toHaveBeenCalledWith(0)
  })

  it('si el HTTP no drena a tiempo, corta las conexiones que quedan', async () => {
    const { d } = deps()
    d.server.close.mockImplementation(() => {})
    await createShutdown({ ...d, stepTimeoutMs: 20 })('SIGTERM')
    expect(d.server.closeAllConnections).toHaveBeenCalled()
  })

  it('una segunda señal no arranca otro cierre', async () => {
    const { d } = deps()
    const shutdown = createShutdown(d)
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')])
    expect(d.closeCollab).toHaveBeenCalledTimes(1)
    expect(d.exit).toHaveBeenCalledTimes(1)
  })

  // El caso que colgaba antes: `server.close()` no termina con un websocket abierto.
  it('con un servidor real y un websocket abierto, termina enseguida', async () => {
    const server = http.createServer((_, res) => res.end('ok'))
    const wss = new WebSocketServer({ server })
    await new Promise((r) => server.listen(0, r))
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
    await new Promise((r) => client.on('open', r))

    const exit = jest.fn()
    const t0 = Date.now()
    await createShutdown({
      server,
      stopCrons: () => {},
      closeCollab: async () => {},
      // lo que hace closeSocketServer / shutdownCollabServer: cortar a los clientes
      closeSockets: async () => { for (const c of wss.clients) c.terminate(); wss.close() },
      releaseLeases: async () => {},
      disconnectDb: async () => {},
      exit, logger: quiet, stepTimeoutMs: 2000,
    })('SIGTERM')

    expect(exit).toHaveBeenCalledWith(0)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(server.listening).toBe(false)
  })
})

describe('cronLock al cerrar', () => {
  beforeEach(() => jest.resetModules())

  it('después de stopAcceptingCrons, runCron no arranca nada', async () => {
    jest.doMock('../../src/lib/prisma', () => ({ $queryRaw: jest.fn(), $executeRaw: jest.fn() }))
    const lock = require('../../src/lib/cronLock')
    const prisma = require('../../src/lib/prisma')
    const fn = jest.fn()
    lock.stopAcceptingCrons()
    await lock.runCron('x', 1000, fn)
    expect(fn).not.toHaveBeenCalled()
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('releaseAllLeases suelta todas las leases de este proceso', async () => {
    jest.doMock('../../src/lib/prisma', () => ({ $executeRaw: jest.fn().mockResolvedValue(2) }))
    const lock = require('../../src/lib/cronLock')
    const prisma = require('../../src/lib/prisma')
    await lock.releaseAllLeases()
    const [strings, owner] = prisma.$executeRaw.mock.calls[0]
    expect(strings.join('?')).toMatch(/DELETE FROM "CronLock" WHERE "owner" = \?/)
    expect(owner).toBe(lock.OWNER)
  })
})
