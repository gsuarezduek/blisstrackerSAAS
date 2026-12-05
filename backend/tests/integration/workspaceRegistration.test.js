/**
 * POST /api/workspaces — crear un workspace.
 *
 * El registro público es solo para cuentas NUEVAS. Antes, con el email de una cuenta
 * existente validaba su contraseña con bcrypt y emitía un JWT de sesión de 12 h sin
 * pasar por el 2FA, con el rate limit global (1000) en vez del del login (15). Ahora
 * responde 409 ACCOUNT_EXISTS sin mirar la contraseña: se inicia sesión (que pide el
 * 2FA) y se crea el workspace con la sesión.
 */
jest.mock('../../src/lib/prisma', () => {
  const tx = {
    workspace:       { create: jest.fn() },
    user:            { create: jest.fn() },
    workspaceMember: { create: jest.fn() },
    subscription:    { create: jest.fn() },
    project:         { create: jest.fn() },
    invitationCode:  { update: jest.fn() },
  }
  return {
    __tx: tx,
    user:      { findFirst: jest.fn(), findUnique: jest.fn() },
    workspace: { update: jest.fn() },
    $transaction: jest.fn(async (fn) => fn(tx)),
  }
})
jest.mock('bcryptjs', () => ({ compare: jest.fn(), hash: jest.fn().mockResolvedValue('hashed') }))
jest.mock('../../src/lib/platformSettings', () => ({
  getSetting:  jest.fn(async (k) => ({ trialDays: 14, defaultMonthlyTokenLimit: 1000000, defaultStorageLimitMb: 1024 }[k])),
  getSettings: jest.fn(async () => ({})),
}))
jest.mock('../../src/services/workspaceSeed.service', () => ({ seedDefaults: jest.fn() }))
jest.mock('../../src/lib/emailVerification', () => ({ createAndSendVerificationEmail: jest.fn().mockResolvedValue(undefined), RESEND_COOLDOWN_MS: 60000 }))
jest.mock('../../src/services/email.service', () => ({
  sendPlatformNotification: jest.fn().mockResolvedValue(undefined),
  platformCard: jest.fn(() => ''),
  escHtml: jest.requireActual('../../src/services/email/_shared').escHtml,
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const bcrypt  = require('bcryptjs')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const tx = prisma.__tx
const EXISTING = { id: 5, name: 'Ana', email: 'ana@test.com', isSuperAdmin: false, sessionValidAfter: null }

// Cada test usa una IP propia: el limiter del registro es por IP y vive en memoria
// del proceso, compartido entre los tests de este archivo.
let ipSeq = 0
const post = (body, { token } = {}) => {
  const r = request(app).post('/api/workspaces').set('X-Forwarded-For', `10.0.0.${++ipSeq}`).send(body)
  return token ? r.set('Authorization', `Bearer ${token}`) : r
}

beforeEach(() => {
  tx.workspace.create.mockImplementation(async ({ data }) => ({ id: 99, name: data.name, slug: data.slug }))
  tx.user.create.mockImplementation(async ({ data }) => ({ id: 42, name: data.name, email: data.email, isSuperAdmin: false }))
  tx.workspaceMember.create.mockResolvedValue({})
  tx.subscription.create.mockResolvedValue({})
  tx.project.create.mockResolvedValue({})
  prisma.workspace.update.mockResolvedValue({})
})

const NEW_WS = { workspaceName: 'Mi Agencia', slug: 'mi-agencia' }

describe('POST /api/workspaces — cuenta existente sin sesión', () => {
  it('no acepta la contraseña: 409 ACCOUNT_EXISTS, sin token y sin crear nada', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: EXISTING.id })
    bcrypt.compare.mockResolvedValue(true) // aunque la contraseña fuera la correcta

    const res = await post({ ...NEW_WS, ownerName: 'Ana', ownerEmail: 'ana@test.com', ownerPassword: 'LaCorrecta123' })

    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ACCOUNT_EXISTS')
    expect(res.body.token).toBeUndefined()
    expect(bcrypt.compare).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
    // Ni siquiera carga el hash: solo pregunta si el email existe.
    expect(prisma.user.findFirst.mock.calls[0][0].select).toEqual({ id: true })
  })

  it('la respuesta es la misma con la contraseña correcta o con otra (no hay oráculo)', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: EXISTING.id })
    const a = await post({ ...NEW_WS, ownerName: 'Ana', ownerEmail: 'ana@test.com', ownerPassword: 'LaCorrecta123' })
    const b = await post({ ...NEW_WS, ownerName: 'Ana', ownerEmail: 'ana@test.com', ownerPassword: 'otra' })
    expect([a.status, a.body]).toEqual([b.status, b.body])
  })
})

describe('POST /api/workspaces — con sesión (ya pasó por el 2FA del login)', () => {
  it('crea el workspace adicional para el usuario de la sesión', async () => {
    prisma.user.findUnique.mockResolvedValue(EXISTING)
    const token = jwt.sign({ userId: EXISTING.id, workspaceId: 1, role: 'owner', isSuperAdmin: false, name: 'Ana', email: 'ana@test.com' }, process.env.JWT_SECRET)

    const res = await post(NEW_WS, { token })

    expect(res.status).toBe(201)
    expect(res.body.token).toBeTruthy()
    expect(res.body.user).toEqual({ id: EXISTING.id, name: 'Ana', email: 'ana@test.com' })
    expect(tx.user.create).not.toHaveBeenCalled()
    expect(tx.workspaceMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: EXISTING.id, role: 'owner' }) })
  })
})

describe('POST /api/workspaces — cuenta nueva', () => {
  it('crea la cuenta y el workspace', async () => {
    prisma.user.findFirst.mockResolvedValue(null)
    const res = await post({ ...NEW_WS, ownerName: 'Beto', ownerEmail: 'beto@test.com', ownerPassword: 'Segura12345' })
    expect(res.status).toBe(201)
    expect(tx.user.create).toHaveBeenCalledWith({ data: expect.objectContaining({ email: 'beto@test.com', password: 'hashed' }) })
  })
})

describe('POST /api/workspaces — rate limit del login', () => {
  it('corta a los 15 intentos desde la misma IP', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: EXISTING.id })
    const body = { ...NEW_WS, ownerName: 'Ana', ownerEmail: 'ana@test.com', ownerPassword: 'x' }
    const statuses = []
    for (let i = 0; i < 16; i++) {
      const res = await request(app).post('/api/workspaces').set('X-Forwarded-For', '10.9.9.9').send(body)
      statuses.push(res.status)
    }
    expect(statuses.slice(0, 15).every(s => s === 409)).toBe(true)
    expect(statuses[15]).toBe(429)
  })

  it('no limita las demás rutas de /api/workspaces', async () => {
    for (let i = 0; i < 16; i++) {
      const res = await request(app).get('/api/workspaces/check-slug?slug=libre').set('X-Forwarded-For', '10.9.9.8')
      expect(res.status).not.toBe(429)
    }
  })
})
