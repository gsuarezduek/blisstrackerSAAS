// Renovación silenciosa de la sesión (auditoría 6.1): POST /api/auth/refresh
// re-emite el token mientras no pasen 30 días desde el último ingreso real
// (`authAt`). Ver lib/sessionToken.js.
jest.mock('../../src/lib/prisma', () => ({
  user:            { findUnique: jest.fn() },
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  userLogin:       { create: jest.fn(() => Promise.resolve({})) },
}))
jest.mock('../../src/services/inactiveWorkspaces.service', () => ({ cancelInactivityMark: jest.fn() }))
jest.mock('../../src/services/lateNotification.service', () => ({ triggerLateCheck: jest.fn() }))

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const app = require('../../src/app')
const { signSessionToken, sessionAuthAt, MAX_SESSION_SECONDS, SESSION_TTL_SECONDS } = require('../../src/lib/sessionToken')
const { verifyToken } = require('../../src/lib/jwt')

const SECRET = process.env.JWT_SECRET
const DAY = 24 * 3600
const now = () => Math.floor(Date.now() / 1000)

function bearer(claims = {}) {
  return `Bearer ${jwt.sign({
    userId: 1, workspaceId: 1, role: 'member', teamRole: 'CM', isSuperAdmin: false, name: 'Ana', email: 'a@t.com',
    iat: now() - 600, exp: now() + 3600, ...claims,
  }, SECRET)}`
}

const refresh = auth => request(app).post('/api/auth/refresh').set('Authorization', auth)

beforeEach(() => {
  jest.clearAllMocks()
  prisma.user.findUnique.mockResolvedValue({ id: 1, name: 'Ana', email: 'a@t.com', isSuperAdmin: false, sessionValidAfter: null })
  prisma.workspaceMember.findUnique.mockResolvedValue({ role: 'admin', teamRole: 'DESIGNER', active: true })
})

describe('signSessionToken', () => {
  const user = { id: 1, name: 'Ana', email: 'a@t.com' }
  const member = { role: 'member', teamRole: 'CM' }

  it('un ingreso nuevo: authAt = ahora, vence en 12 h y sirve como sesión (sin purpose)', () => {
    const d = verifyToken(signSessionToken(user, member, { id: 3 }))
    expect(d.authAt).toBeGreaterThanOrEqual(now() - 1)
    expect(d.exp - d.authAt).toBe(SESSION_TTL_SECONDS)
    expect(d).toMatchObject({ userId: 1, workspaceId: 3, role: 'member', teamRole: 'CM', isSuperAdmin: false })
    expect(d.purpose).toBeUndefined()
  })

  it('cerca del tope, el token no vence después de los 30 días', () => {
    const authAt = now() - MAX_SESSION_SECONDS + 3600 // falta 1 h para el tope
    const d = verifyToken(signSessionToken(user, member, { id: 3 }, { authAt }))
    expect(d.authAt).toBe(authAt)
    expect(d.exp).toBe(authAt + MAX_SESSION_SECONDS)
  })

  it('un token viejo sin authAt usa su iat', () => {
    expect(sessionAuthAt({ iat: 100 })).toBe(100)
    expect(sessionAuthAt({ iat: 100, authAt: 50 })).toBe(50)
  })
})

describe('POST /api/auth/refresh', () => {
  it('devuelve un token nuevo con el mismo authAt y el rol leído de la base', async () => {
    const authAt = now() - 3 * DAY
    const res = await refresh(bearer({ authAt }))
    expect(res.status).toBe(200)
    const d = verifyToken(res.body.token)
    expect(d.authAt).toBe(authAt)
    expect(d).toMatchObject({ userId: 1, workspaceId: 1, role: 'admin', teamRole: 'DESIGNER' })
    expect(d.exp).toBeGreaterThan(now() + SESSION_TTL_SECONDS - 5)
  })

  it('pasados 30 días desde el ingreso: 401 SESSION_MAX_AGE', async () => {
    const res = await refresh(bearer({ authAt: now() - 31 * DAY }))
    expect(res.status).toBe(401)
    expect(res.body.code).toBe('SESSION_MAX_AGE')
  })

  it('miembro desactivado o fuera del workspace: 401', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue({ role: 'member', teamRole: 'CM', active: false })
    expect((await refresh(bearer())).status).toBe(401)
    prisma.workspaceMember.findUnique.mockResolvedValue(null)
    expect((await refresh(bearer())).status).toBe(401)
  })

  it('una sesión revocada (cambio de contraseña) no se renueva', async () => {
    prisma.user.findUnique.mockResolvedValue({ sessionValidAfter: new Date() })
    const res = await refresh(bearer())
    expect(res.status).toBe(401)
    expect(res.body.code).toBe('SESSION_EXPIRED')
  })

  it('la sesión de soporte y los tokens del MCP no se renuevan', async () => {
    expect((await refresh(bearer({ purpose: 'impersonation', impersonatedBy: 9 }))).status).toBe(403)
    expect((await refresh(bearer({ workspaceId: undefined, mcpTokenId: 4 }))).status).toBe(403)
  })

  it('un token vencido no se renueva (hay que volver a entrar)', async () => {
    const res = await refresh(bearer({ iat: now() - 13 * 3600, exp: now() - 60 }))
    expect(res.status).toBe(401)
  })

  it('cambiar de workspace conserva el authAt (no estira el tope)', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ id: 2, slug: 'otra', status: 'active' })
    prisma.workspaceMember.findUnique.mockResolvedValue({ role: 'member', teamRole: 'CM', active: true })
    const authAt = now() - 10 * DAY
    const res = await request(app).post('/api/auth/switch-workspace').set('Authorization', bearer({ authAt })).send({ targetSlug: 'otra' })
    expect(res.status).toBe(200)
    expect(verifyToken(res.body.token)).toMatchObject({ workspaceId: 2, authAt })
  })
})
