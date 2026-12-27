// Health check de disponibilidad (auditoría 9.2): /api/health/ready consulta la base
// para el monitoreo externo; /api/health sigue estático (es el de Railway, y no
// tiene que reiniciar el backend en cadena si se cae la base).
jest.mock('../../src/lib/prisma', () => ({ $queryRaw: jest.fn() }))

const request = require('supertest')
const prisma = require('../../src/lib/prisma')
const { checkReady } = require('../../src/lib/healthReady')
const app = require('../../src/app')

let errSpy
beforeEach(() => { jest.clearAllMocks(); errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => errSpy.mockRestore())

describe('/api/health/ready', () => {
  test('base OK → 200 con la latencia, sin cache', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }])
    const res = await request(app).get('/api/health/ready')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, db: 'ok' })
    expect(typeof res.body.latencyMs).toBe('number')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  test('base caída → 503 sin detalles del error', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error("Can't reach database server at db.internal:5432"))
    const res = await request(app).get('/api/health/ready')
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ ok: false, db: 'down' })
  })

  test('/api/health no toca la base (es el healthcheck de Railway)', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('caída'))
    const res = await request(app).get('/api/health')
    expect(res.status).toBe(200)
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })
})

test('una base que no contesta corta por el tope de tiempo', async () => {
  const db = { $queryRaw: () => new Promise(() => {}) }
  await expect(checkReady({ timeoutMs: 20, db })).resolves.toEqual({ ok: false, db: 'down' })
})
