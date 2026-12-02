jest.mock('../../src/lib/prisma', () => {
  const prisma = {
    workspace:                { findUnique: jest.fn() },
    featureFlag:               { findUnique: jest.fn() },
    workspaceMember:           { findUnique: jest.fn() },
    googleCalendarConnection:  { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  }
  return prisma
})

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1

function makeToken(userId = 1, role = 'member') {
  return `Bearer ${jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Test User', email: 'test@bliss.ar' },
    SECRET,
  )}`
}

function mockWorkspace() {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', timezone: 'America/Argentina/Buenos_Aires',
    disabledFeatureKeys: '[]', moduleAccess: null,
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 1, role: 'member', active: true })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'calendario', enabledGlobally: true, enabledWorkspaceIds: '[]' })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockWorkspace()
})

describe('GET /api/calendar/google/auth-url', () => {
  it('pide calendar.events.owned (+ openid email) y nunca el calendar.events amplio', async () => {
    const res = await request(app)
      .get('/api/calendar/google/auth-url')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)

    expect(res.status).toBe(200)
    const scopes = new URL(res.body.url).searchParams.get('scope').split(' ')
    expect(scopes).toEqual(expect.arrayContaining([
      'https://www.googleapis.com/auth/calendar.events.owned', 'openid', 'email',
    ]))
    expect(scopes).not.toContain('https://www.googleapis.com/auth/calendar.events')
  })
})

describe('GET /api/calendar/google/status', () => {
  it('connected:false cuando no hay conexión guardada', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue(null)
    const res = await request(app)
      .get('/api/calendar/google/status')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
    expect(res.body).toEqual({ connected: false, accountEmail: null, status: null, needsReconnect: false })
  })

  it('connected:true con el email de la cuenta conectada', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue({
      accountEmail: 'yo@gmail.com', status: 'active', connectedAt: new Date(),
    })
    const res = await request(app)
      .get('/api/calendar/google/status')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
    expect(res.body).toEqual({ connected: true, accountEmail: 'yo@gmail.com', status: 'active', needsReconnect: false })
  })

  it('un status expired no cuenta como conectado', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue({
      accountEmail: 'yo@gmail.com', status: 'expired', connectedAt: new Date(),
    })
    const res = await request(app)
      .get('/api/calendar/google/status')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
    expect(res.body.connected).toBe(false)
    // Hay conexión pero caída: la UI muestra el aviso con "Reconectar".
    expect(res.body.needsReconnect).toBe(true)
  })

  it('conectada sin el permiso del calendario también pide reconectar', async () => {
    prisma.googleCalendarConnection.findUnique.mockResolvedValue({
      accountEmail: 'yo@gmail.com', status: 'missing_scope', connectedAt: new Date(),
    })
    const res = await request(app)
      .get('/api/calendar/google/status')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
    expect(res.body).toMatchObject({ connected: false, status: 'missing_scope', needsReconnect: true })
  })
})

describe('DELETE /api/calendar/google', () => {
  it('borra la conexión del usuario actual en este workspace', async () => {
    prisma.googleCalendarConnection.deleteMany.mockResolvedValue({ count: 1 })
    const res = await request(app)
      .delete('/api/calendar/google')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
    expect(res.status).toBe(200)
    expect(prisma.googleCalendarConnection.deleteMany).toHaveBeenCalledWith({
      where: { userId: 1, workspaceId: WORKSPACE_ID },
    })
  })
})
