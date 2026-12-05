/**
 * Ninguna respuesta de auth, perfil o miembros contiene el hash de la contraseña,
 * el secret del 2FA ni el legajo (DNI, CUIT, banco, salud) de una cuenta.
 *
 * El usuario de la base trae TODO cargado. El mock de `prisma.user` imita a Prisma:
 * respeta `select` y aplica el mismo omit global que lib/prisma.js (password y
 * totpSecret afuera salvo `omit: WITH_SECRETS`). Así lo que se prueba es lo que
 * depende del código: que lo que una consulta sí trae —el hash en el login, por
 * ejemplo— nunca termine serializado.
 */
const FULL_USER = {
  id: 1, name: 'Ana', email: 'ana@test.com', avatar: '2bee.png', emailVerified: true,
  isSuperAdmin: false, googleId: null, sessionValidAfter: null,
  password: '$2a$10$HASHHASHHASHHASHHASHHASHHASHHASHHASHHASHHASHHASHHASHHA',
  totpSecret: 'ENCRYPTED-TOTP-SECRET', totpConfirmedAt: null,
  dni: '30111222', cuit: '20-30111222-9', bankName: 'Banco X', alias: 'ana.alias',
  medicalConditions: 'asma', bloodType: '0+', emergencyContact: 'Juan 1155', address: 'Calle 1',
}
const SECRET_FIELDS = ['password', 'totpSecret']
const LEGAJO_FIELDS = ['dni', 'cuit', 'bankName', 'alias', 'medicalConditions', 'bloodType', 'emergencyContact', 'address']

function applyQuery(row, args = {}) {
  if (!row) return row
  if (args.select) {
    return Object.fromEntries(Object.entries(args.select).filter(([, v]) => v === true).map(([k]) => [k, row[k] ?? null]))
  }
  const out = { ...row }
  for (const f of SECRET_FIELDS) if (args.omit?.[f] !== false) delete out[f]
  return out
}

jest.mock('../../src/lib/prisma', () => ({
  user:            { findUnique: jest.fn(), findFirst: jest.fn() },
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
  userLogin:       { create: jest.fn() },
  mfaRecoveryCode: { count: jest.fn() },
  mcpToken:        { findUnique: jest.fn() },
  avatar:          { findFirst: jest.fn(), findUnique: jest.fn() },
}))
jest.mock('bcryptjs', () => ({ compare: jest.fn(), hash: jest.fn() }))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const bcrypt  = require('bcryptjs')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const WORKSPACE = { id: 1, slug: 'bliss', status: 'active', name: 'Bliss', billingExempt: true }
const MEMBER = { workspaceId: 1, userId: 1, role: 'admin', teamRole: 'DESIGNER', active: true, dailyInsightEnabled: true, notesBoardEnabled: true, extraTeamRoles: [] }
const token = () => jwt.sign({ userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'Ana', email: 'ana@test.com' }, process.env.JWT_SECRET)

function expectClean(res) {
  const body = JSON.stringify(res.body)
  for (const f of [...SECRET_FIELDS, ...LEGAJO_FIELDS]) expect(body).not.toContain(`"${f}"`)
  expect(body).not.toContain(FULL_USER.password)
  expect(body).not.toContain(FULL_USER.totpSecret)
  expect(body).not.toContain(FULL_USER.dni)
}

beforeEach(() => {
  prisma.user.findUnique.mockImplementation(async (args) => applyQuery(FULL_USER, args))
  prisma.user.findFirst.mockImplementation(async (args) => applyQuery(FULL_USER, args))
  prisma.workspace.findUnique.mockResolvedValue(WORKSPACE)
  prisma.workspaceMember.findUnique.mockResolvedValue(MEMBER)
  prisma.workspaceMember.findMany.mockImplementation(async (args) => [{
    ...MEMBER, joinedAt: new Date(), vacationDays: 14, workStartTime: null, workEndTime: null,
    workspace: WORKSPACE,
    user: args?.select?.user?.select ? applyQuery(FULL_USER, args.select.user) : applyQuery(FULL_USER),
  }])
  prisma.userLogin.create.mockResolvedValue({})
  prisma.mfaRecoveryCode.count.mockResolvedValue(0)
  bcrypt.compare.mockResolvedValue(true)
})

describe('respuestas sin secretos ni legajo', () => {
  it('POST /api/auth/login con workspace (la consulta sí trae el hash)', async () => {
    const res = await request(app).post('/api/auth/login').set('X-Workspace', 'bliss')
      .send({ email: 'ana@test.com', password: 'Correcta123' })
    expect(res.status).toBe(200)
    expect(res.body.token).toBeTruthy()
    // El login de verdad tuvo el hash para comparar…
    expect(prisma.user.findFirst.mock.calls[0][0].omit).toEqual({ password: false, totpSecret: false })
    // …y no lo devuelve.
    expectClean(res)
  })

  it('POST /api/auth/login sin workspace (lista de workspaces)', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ email: 'ana@test.com', password: 'Correcta123' })
    expect(res.status).toBe(200)
    expectClean(res)
  })

  it('GET /api/auth/me', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token()}`).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expectClean(res)
  })

  it('GET /api/workspaces/current/members', async () => {
    const res = await request(app).get('/api/workspaces/current/members').set('Authorization', `Bearer ${token()}`).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(1)
    expectClean(res)
  })

  // El perfil propio sí muestra el legajo (es de la persona), pero la consulta trae
  // el secret del 2FA para calcular `mfaEnabled` y la respuesta tiene que sacarlo.
  it('GET /api/profile: el legajo propio sí, el secret del 2FA no', async () => {
    const res = await request(app).get('/api/profile').set('Authorization', `Bearer ${token()}`).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expect(prisma.user.findUnique.mock.calls.some(([a]) => a?.select?.totpSecret === true)).toBe(true)
    expect(res.body.dni).toBe(FULL_USER.dni)
    const body = JSON.stringify(res.body)
    for (const f of SECRET_FIELDS) expect(body).not.toContain(`"${f}"`)
    expect(body).not.toContain(FULL_USER.totpSecret)
    expect(body).not.toContain(FULL_USER.password)
  })

  it('POST /api/auth/switch-workspace', async () => {
    const res = await request(app).post('/api/auth/switch-workspace').set('Authorization', `Bearer ${token()}`).set('X-Workspace', 'bliss')
      .send({ targetSlug: 'bliss' })
    expect(res.status).toBe(200)
    expectClean(res)
  })
})
