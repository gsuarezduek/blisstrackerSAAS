/**
 * Los links que se mandan por mail desde rutas sin resolveWorkspace (recuperar
 * contraseña, reenviar la verificación) toman el subdominio del header X-Workspace
 * solo si es un workspace del que la persona es miembro activo. Antes se usaba tal
 * cual: con `X-Workspace: evil.example/` el link de reset —con el token— apuntaba
 * al host del atacante, y cualquiera podía pedirlo para el email de otro.
 */
jest.mock('../../src/lib/prisma', () => ({
  user:                   { findFirst: jest.fn(), findUnique: jest.fn() },
  workspace:              { findUnique: jest.fn() },
  workspaceMember:        { findFirst: jest.fn(), findUnique: jest.fn() },
  passwordResetToken:     { updateMany: jest.fn(), create: jest.fn() },
  emailVerificationToken: { updateMany: jest.fn(), create: jest.fn(), findFirst: jest.fn() },
}))
jest.mock('../../src/services/email.service', () => ({
  sendPasswordReset:     jest.fn().mockResolvedValue(undefined),
  sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { sendPasswordReset, sendVerificationEmail } = require('../../src/services/email.service')
const app     = require('../../src/app')

const ENV_KEYS = ['APP_DOMAIN', 'APP_URL', 'NODE_ENV']
let savedEnv
beforeAll(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
  process.env.APP_DOMAIN = 'blisstracker.app'
  delete process.env.APP_URL
})
afterAll(() => {
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k] }
})

const USER = { id: 7, name: 'Ana', email: 'ana@test.com', emailVerified: false, sessionValidAfter: null }

// Ana es miembro activo de "bliss" y de nada más.
function membership() {
  prisma.workspaceMember.findFirst.mockImplementation(async ({ where }) =>
    where.userId === USER.id && where.active === true && where.workspace?.slug === 'bliss'
      ? { workspace: { slug: 'bliss' } }
      : null)
}

beforeEach(() => {
  prisma.user.findFirst.mockResolvedValue(USER)
  prisma.user.findUnique.mockResolvedValue(USER)
  prisma.passwordResetToken.updateMany.mockResolvedValue({ count: 0 })
  prisma.passwordResetToken.create.mockResolvedValue({})
  prisma.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 })
  prisma.emailVerificationToken.create.mockResolvedValue({})
  prisma.emailVerificationToken.findFirst.mockResolvedValue(null)
  membership()
})

const resetHost = () => new URL(sendPasswordReset.mock.calls[0][2]).host
const verifyHost = () => new URL(sendVerificationEmail.mock.calls[0][2]).host

describe('POST /api/auth/forgot-password — host del link', () => {
  const forgot = (slug) => {
    const r = request(app).post('/api/auth/forgot-password').send({ email: 'ana@test.com' })
    return slug === undefined ? r : r.set('X-Workspace', slug)
  }

  it.each([
    ['evil.example/', 'un slug que cambia de host'],
    ['user@evil.example', 'un slug con @'],
    ['otra-agencia', 'un workspace del que no es miembro'],
  ])('con X-Workspace %p (%s) el link va a la app, nunca a otro host', async (slug) => {
    const res = await forgot(slug)
    expect(res.status).toBe(200)
    expect(resetHost()).toBe('app.blisstracker.app')
    expect(sendPasswordReset.mock.calls[0][2]).not.toContain('evil')
  })

  it('con el workspace de la persona, el link va a su subdominio', async () => {
    await forgot('bliss')
    expect(resetHost()).toBe('bliss.blisstracker.app')
  })

  it('sin header, a la app', async () => {
    await forgot()
    expect(resetHost()).toBe('app.blisstracker.app')
  })
})

describe('POST /api/auth/resend-verification — host del link', () => {
  const auth = `Bearer ${jwt.sign({ userId: USER.id, workspaceId: 1, role: 'member', isSuperAdmin: false, name: 'Ana', email: 'ana@test.com' }, process.env.JWT_SECRET)}`

  it('con un slug que cambia de host, el link va a la app', async () => {
    const res = await request(app).post('/api/auth/resend-verification').set('Authorization', auth).set('X-Workspace', 'evil.example/')
    expect(res.status).toBe(200)
    expect(verifyHost()).toBe('app.blisstracker.app')
  })

  it('con un workspace ajeno, a la app', async () => {
    await request(app).post('/api/auth/resend-verification').set('Authorization', auth).set('X-Workspace', 'otra-agencia')
    expect(verifyHost()).toBe('app.blisstracker.app')
  })

  it('con el workspace de la persona, a su subdominio', async () => {
    await request(app).post('/api/auth/resend-verification').set('Authorization', auth).set('X-Workspace', 'bliss')
    expect(verifyHost()).toBe('bliss.blisstracker.app')
  })
})
