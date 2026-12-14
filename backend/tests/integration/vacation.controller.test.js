jest.mock('../../src/lib/prisma', () => {
  const prisma = {
    workspace: { findUnique: jest.fn() },
    featureFlag: { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    vacationRequest: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn() },
    vacationAdjustment: { findMany: jest.fn(), create: jest.fn() },
    user: { findUnique: jest.fn() },
    notification: { create: jest.fn(), createMany: jest.fn() },
  }
  // Soporta tanto $transaction([...]) como $transaction(async tx => ...): en el
  // caso de callback, le pasa el propio mock (todos los métodos ya están mockeados ahí).
  prisma.$transaction = jest.fn((arg) => (
    typeof arg === 'function' ? arg(prisma) : Promise.all(arg)
  ))
  return prisma
})

jest.mock('../../src/services/email.service', () => ({
  sendVacationRequestEmail: jest.fn().mockResolvedValue(undefined),
  sendVacationReviewEmail:  jest.fn().mockResolvedValue(undefined),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { sendVacationRequestEmail, sendVacationReviewEmail } = require('../../src/services/email.service')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1

// Fechas siempre en el futuro (>48h) para pasar la validación del controller
function futureDate(daysFromNow) {
  const d = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000)
  return d.toLocaleDateString('en-CA') // YYYY-MM-DD
}
const DATE_START = futureDate(3)
const DATE_END   = futureDate(7)
const DATE_SAME  = futureDate(4)

function makeToken(userId = 1, role = 'member') {
  return `Bearer ${jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Test User', email: 'test@bliss.ar' },
    SECRET,
  )}`
}

function mockWorkspace(role = 'member') {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss Marketing',
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({
    workspaceId: WORKSPACE_ID, userId: 1, role, active: true,
  })
  // El router de vacation ahora exige el feature flag 'rrhh' (sembrado enabledGlobally:true
  // en producción para no cortarle el acceso a workspaces existentes — ver migración
  // 20260909_add_rrhh_module_and_benefit_banks). Acá lo mockeamos habilitado por default.
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'rrhh', enabledGlobally: true, enabledWorkspaceIds: '[]' })
}

// ── POST /api/vacation/my/request ─────────────────────────────────────────────

describe('POST /api/vacation/my/request', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockWorkspace('member')
  })

  it('crea una solicitud correctamente y retorna 201', async () => {
    const created = { id: 10, workspaceId: WORKSPACE_ID, userId: 1, startDate: DATE_START, endDate: DATE_END, type: 'vacaciones', status: 'pending' }
    prisma.vacationRequest.create.mockResolvedValue(created)
    prisma.user.findUnique.mockResolvedValue({ name: 'Test User', email: 'test@bliss.ar' })
    prisma.workspaceMember.findMany.mockResolvedValue([
      { user: { id: 2, email: 'admin@bliss.ar' } },
    ])
    prisma.notification.createMany.mockResolvedValue({ count: 1 })

    const res = await request(app)
      .post('/api/vacation/my/request')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ startDate: DATE_START, endDate: DATE_END, type: 'vacaciones' })

    expect(res.status).toBe(201)
    expect(res.body.id).toBe(10)
  })

  it('envía email a los admins del workspace', async () => {
    prisma.vacationRequest.create.mockResolvedValue({ id: 11, workspaceId: WORKSPACE_ID, userId: 1, startDate: DATE_SAME, endDate: DATE_SAME, type: 'enfermedad', status: 'pending' })
    prisma.user.findUnique.mockResolvedValue({ name: 'Test User', email: 'test@bliss.ar' })
    prisma.workspaceMember.findMany.mockResolvedValue([
      { user: { id: 2, email: 'admin@bliss.ar' } },
      { user: { id: 3, email: 'owner@bliss.ar' } },
    ])
    prisma.notification.createMany.mockResolvedValue({ count: 2 })

    await request(app)
      .post('/api/vacation/my/request')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ startDate: DATE_SAME, endDate: DATE_SAME, type: 'enfermedad' })

    expect(sendVacationRequestEmail).toHaveBeenCalledWith(
      ['admin@bliss.ar', 'owner@bliss.ar'],
      'Test User',
      'Bliss Marketing',
      expect.objectContaining({ startDate: DATE_SAME, type: 'enfermedad' }),
      WORKSPACE_ID,
    )
  })

  it('retorna 400 si faltan fechas', async () => {
    const res = await request(app)
      .post('/api/vacation/my/request')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ type: 'vacaciones' })

    expect(res.status).toBe(400)
  })

  it('retorna 400 si el tipo de licencia es inválido', async () => {
    const res = await request(app)
      .post('/api/vacation/my/request')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ startDate: DATE_START, endDate: DATE_END, type: 'tipoInvalido' })

    expect(res.status).toBe(400)
  })

  it('retorna 400 si endDate es anterior a startDate', async () => {
    const res = await request(app)
      .post('/api/vacation/my/request')
      .set('Authorization', makeToken())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ startDate: DATE_END, endDate: DATE_START, type: 'vacaciones' })

    expect(res.status).toBe(400)
  })
})

// ── PATCH /api/vacation/admin/requests/:id ────────────────────────────────────

describe('PATCH /api/vacation/admin/requests/:id', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockWorkspace('admin')
    // Reemplazar el mock de workspaceMember.findUnique para admin
    prisma.workspaceMember.findUnique.mockResolvedValue({
      workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true,
    })
  })

  it('aprueba una solicitud pendiente y retorna 200', async () => {
    const pending = {
      id: 5, workspaceId: WORKSPACE_ID, status: 'pending',
      startDate: '2026-05-01', endDate: '2026-05-05',
      user: { id: 2, name: 'Empleado', email: 'empleado@bliss.ar' },
    }
    const approved = { ...pending, status: 'approved', reviewedBy: { id: 1, name: 'Admin' } }

    prisma.vacationRequest.findFirst.mockResolvedValue(pending)
    prisma.vacationRequest.updateMany.mockResolvedValue({ count: 1 })
    prisma.vacationRequest.findUnique.mockResolvedValue(approved)
    prisma.notification.create.mockResolvedValue({})

    const res = await request(app)
      .patch('/api/vacation/admin/requests/5')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'approved' })

    expect(res.status).toBe(200)
    expect(res.body.status).toBe('approved')
  })

  // 2026-05-01 es viernes: vie→mar son 3 días hábiles o 5 corridos.
  async function approveVacation(workspaceExtra) {
    prisma.workspace.findUnique.mockResolvedValue({
      id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss Marketing', ...workspaceExtra,
    })
    prisma.workspaceMember.findUnique.mockResolvedValue({
      workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true, vacationDays: 20,
    })
    const pending = {
      id: 5, workspaceId: WORKSPACE_ID, userId: 2, status: 'pending', type: 'vacaciones',
      startDate: '2026-05-01', endDate: '2026-05-05',
      user: { id: 2, name: 'Empleado', email: 'empleado@bliss.ar' },
    }
    prisma.vacationRequest.findFirst.mockResolvedValue(pending)
    prisma.vacationRequest.updateMany.mockResolvedValue({ count: 1 })
    prisma.vacationRequest.findUnique.mockResolvedValue({ ...pending, status: 'approved' })
    prisma.workspaceMember.update.mockResolvedValue({})
    prisma.vacationAdjustment.create.mockResolvedValue({})
    prisma.notification.create.mockResolvedValue({})

    const res = await request(app)
      .patch('/api/vacation/admin/requests/5')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'approved' })
    expect(res.status).toBe(200)
    return prisma.workspaceMember.update.mock.calls[0][0].data.vacationDays
  }

  it('al aprobar vacaciones descuenta días hábiles por default', async () => {
    expect(await approveVacation({})).toBe(17)
  })

  it('al aprobar vacaciones descuenta días corridos si el workspace lo eligió', async () => {
    expect(await approveVacation({ vacationCalendarDays: true })).toBe(15)
  })

  it('rechaza una solicitud pendiente y retorna 200', async () => {
    const pending = {
      id: 6, workspaceId: WORKSPACE_ID, status: 'pending',
      startDate: '2026-06-01', endDate: '2026-06-03',
      user: { id: 2, name: 'Empleado', email: 'empleado@bliss.ar' },
    }
    const rejected = { ...pending, status: 'rejected', reviewNote: 'Período de alta demanda', reviewedBy: { id: 1, name: 'Admin' } }

    prisma.vacationRequest.findFirst.mockResolvedValue(pending)
    prisma.vacationRequest.updateMany.mockResolvedValue({ count: 1 })
    prisma.vacationRequest.findUnique.mockResolvedValue(rejected)
    prisma.notification.create.mockResolvedValue({})

    const res = await request(app)
      .patch('/api/vacation/admin/requests/6')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'rejected', reviewNote: 'Período de alta demanda' })

    expect(res.status).toBe(200)
    expect(res.body.status).toBe('rejected')
    expect(sendVacationReviewEmail).toHaveBeenCalled()
  })

  it('retorna 400 si el status es inválido', async () => {
    const res = await request(app)
      .patch('/api/vacation/admin/requests/1')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'pending' })

    expect(res.status).toBe(400)
  })

  it('retorna 409 si la solicitud ya fue revisada', async () => {
    prisma.vacationRequest.findFirst.mockResolvedValue({
      id: 7, status: 'approved',
      user: { id: 2, name: 'Empleado', email: 'empleado@bliss.ar' },
    })

    const res = await request(app)
      .patch('/api/vacation/admin/requests/7')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'rejected' })

    expect(res.status).toBe(409)
  })

  it('retorna 403 si el usuario no es admin', async () => {
    // Sobreescribir mock para simular miembro normal
    prisma.workspaceMember.findUnique.mockResolvedValue({
      workspaceId: WORKSPACE_ID, userId: 1, role: 'member', active: true,
    })

    const res = await request(app)
      .patch('/api/vacation/admin/requests/1')
      .set('Authorization', makeToken(1, 'member'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({ status: 'approved' })

    expect(res.status).toBe(403)
  })
})

// ── GET /api/vacation/admin/requests ──────────────────────────────────────────
// Desactivar a alguien lo saca de RRHH: sus licencias no pueden seguir en la cola
// de aprobaciones, en el calendario ni en "fuera del equipo". No se borran — el
// legajo (que pide por userId) las sigue mostrando y reactivarlo las devuelve.

describe('GET /api/vacation/admin/requests', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockWorkspace('admin')
    prisma.workspaceMember.findUnique.mockResolvedValue({
      workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true,
    })
    prisma.vacationRequest.findMany.mockResolvedValue([])
  })

  it('la lista de todos sólo trae licencias de miembros activos', async () => {
    const res = await request(app)
      .get('/api/vacation/admin/requests')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)

    expect(res.status).toBe(200)
    expect(prisma.vacationRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user: { workspaceMembers: { some: { workspaceId: WORKSPACE_ID, active: true } } },
        }),
      }),
    )
  })

  it('pedir una persona concreta trae su historial aunque esté desactivada', async () => {
    const res = await request(app)
      .get('/api/vacation/admin/requests?userId=7')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)

    expect(res.status).toBe(200)
    const { where } = prisma.vacationRequest.findMany.mock.calls[0][0]
    expect(where.userId).toBe(7)
    expect(where.user).toBeUndefined()
  })
})

// ── PATCH /api/vacation/admin/requests/:id/edit — saldo ──────────────────────

describe('PATCH /api/vacation/admin/requests/:id/edit (saldo de vacaciones)', () => {
  // 2026-05-01 es viernes: vie→mar son 3 días hábiles o 5 corridos.
  const base = {
    id: 5, workspaceId: WORKSPACE_ID, userId: 2, type: 'vacaciones',
    startDate: '2026-05-01', endDate: '2026-05-05', reviewNote: null,
    user: { id: 2, name: 'Empleado', email: 'empleado@bliss.ar' },
  }

  async function edit(existing, body, workspaceExtra = {}, updatedCount = 1) {
    jest.clearAllMocks()
    mockWorkspace('admin')
    prisma.workspace.findUnique.mockResolvedValue({
      id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss Marketing', ...workspaceExtra,
    })
    prisma.workspaceMember.findUnique.mockResolvedValue({
      workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true, vacationDays: 20,
    })
    prisma.vacationRequest.findFirst.mockResolvedValue(existing)
    prisma.vacationRequest.updateMany.mockResolvedValue({ count: updatedCount })
    prisma.vacationRequest.findUnique.mockResolvedValue({ ...existing, ...body })
    prisma.workspaceMember.update.mockResolvedValue({})
    prisma.vacationAdjustment.create.mockResolvedValue({})
    prisma.notification.create.mockResolvedValue({})
    return request(app)
      .patch('/api/vacation/admin/requests/5/edit')
      .set('Authorization', makeToken(1, 'admin'))
      .set('X-Workspace', WORKSPACE_SLUG)
      .send(body)
  }
  const newBalance = () => prisma.workspaceMember.update.mock.calls[0]?.[0].data.vacationDays
  const savedData = () => prisma.vacationRequest.updateMany.mock.calls[0][0].data

  it('pasar a aprobada desde Editar descuenta del saldo', async () => {
    const res = await edit({ ...base, status: 'pending', chargedDays: 0 }, { status: 'approved' })
    expect(res.status).toBe(200)
    expect(newBalance()).toBe(17)
    expect(savedData().chargedDays).toBe(3)
    expect(prisma.vacationAdjustment.create.mock.calls[0][0].data.description).toMatch(/^Descuento por licencia editada/)
  })

  it('respeta el criterio de días corridos', async () => {
    await edit({ ...base, status: 'pending', chargedDays: 0 }, { status: 'approved' }, { vacationCalendarDays: true })
    expect(newBalance()).toBe(15)
  })

  it('dejar de estar aprobada devuelve lo descontado', async () => {
    const res = await edit({ ...base, status: 'approved', chargedDays: 3 }, { status: 'rejected' })
    expect(res.status).toBe(200)
    expect(newBalance()).toBe(23)
    expect(savedData().chargedDays).toBe(0)
    expect(prisma.vacationAdjustment.create.mock.calls[0][0].data.description).toMatch(/^Devolución por licencia editada/)
  })

  it('cambiar las fechas de una aprobada ajusta por la diferencia', async () => {
    // vie 1 → vie 8 de mayo = 6 hábiles; antes se habían descontado 3
    await edit({ ...base, status: 'approved', chargedDays: 3 }, { endDate: '2026-05-08' })
    expect(newBalance()).toBe(17)
    expect(savedData().chargedDays).toBe(6)
  })

  it('cambiar sólo la nota no toca el saldo (aunque haya cambiado el criterio)', async () => {
    await edit({ ...base, status: 'approved', chargedDays: 3 }, { reviewNote: 'ok' }, { vacationCalendarDays: true })
    expect(prisma.workspaceMember.update).not.toHaveBeenCalled()
    expect(savedData().chargedDays).toBeUndefined()
  })

  it('una aprobada sin registro de lo descontado no toca el saldo y lo avisa', async () => {
    const res = await edit({ ...base, status: 'approved', chargedDays: null }, { status: 'rejected' })
    expect(res.status).toBe(200)
    expect(res.body.balanceSkipped).toBe(true)
    expect(prisma.workspaceMember.update).not.toHaveBeenCalled()
  })

  it('si otra edición la cambió en el medio devuelve 409 sin tocar el saldo', async () => {
    const res = await edit({ ...base, status: 'pending', chargedDays: 0 }, { status: 'approved' }, {}, 0)
    expect(res.status).toBe(409)
    expect(prisma.workspaceMember.update).not.toHaveBeenCalled()
  })
})
