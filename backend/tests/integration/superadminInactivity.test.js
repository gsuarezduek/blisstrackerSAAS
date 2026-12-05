// SuperAdmin: excluir un workspace del borrado por inactividad y cancelar una
// eliminación programada. Y el registro de ingresos: Impersonar no cuenta como
// ingreso del miembro (si contara, revisar un workspace como soporte le reiniciaría
// el reloj de inactividad y le ensuciaría RRHH → Ingresos al owner).
jest.mock('../../src/lib/prisma', () => ({
  user:                     { findUnique: jest.fn() },
  workspace:                { findUnique: jest.fn(), update: jest.fn() },
  workspaceDeletionRequest: { updateMany: jest.fn() },
  userLogin:                { create: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')
const { recordLogin } = require('../../src/controllers/auth.controller')

const auth = `Bearer ${jwt.sign(
  { userId: 99, workspaceId: null, role: 'owner', isSuperAdmin: true, name: 'Super', email: 'super@bliss.ar' },
  process.env.JWT_SECRET,
)}`

beforeEach(() => {
  jest.clearAllMocks()
  prisma.user.findUnique.mockResolvedValue({ isSuperAdmin: true })
  prisma.workspace.findUnique.mockResolvedValue({ id: 5 })
  prisma.workspace.update.mockResolvedValue({})
  prisma.workspaceDeletionRequest.updateMany.mockResolvedValue({ count: 1 })
  prisma.userLogin.create.mockResolvedValue({})
})

describe('PATCH /api/superadmin/workspaces/:id/inactivity-exempt', () => {
  const patch = body => request(app).patch('/api/superadmin/workspaces/5/inactivity-exempt').set('Authorization', auth).send(body)

  it('excluir levanta la marca de inactividad', async () => {
    const res = await patch({ exempt: true })
    expect(res.status).toBe(200)
    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { inactivityDeletionExempt: true } })
    expect(prisma.workspaceDeletionRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 5, reason: 'inactivity', cancelledAt: null },
    }))
  })

  it('volver a incluir no toca solicitudes', async () => {
    expect((await patch({ exempt: false })).status).toBe(200)
    expect(prisma.workspaceDeletionRequest.updateMany).not.toHaveBeenCalled()
  })

  it('valida el body', async () => {
    expect((await patch({ exempt: 'si' })).status).toBe(400)
  })
})

describe('DELETE /api/superadmin/workspaces/:id/deletion-request', () => {
  const del = () => request(app).delete('/api/superadmin/workspaces/5/deletion-request').set('Authorization', auth)

  it('cancela la solicitud viva, sea cual sea el motivo', async () => {
    expect((await del()).status).toBe(200)
    const { where, data } = prisma.workspaceDeletionRequest.updateMany.mock.calls[0][0]
    expect(where).toEqual({ workspaceId: 5, cancelledAt: null })
    expect(data.cancelledById).toBe(99)
  })

  it('404 si no había nada programado', async () => {
    prisma.workspaceDeletionRequest.updateMany.mockResolvedValue({ count: 0 })
    expect((await del()).status).toBe(404)
  })
})

describe('recordLogin (POST /api/auth/record-login)', () => {
  const res = () => ({ json: jest.fn() })

  it('una sesión de Impersonar no registra ingreso ni levanta la marca', async () => {
    const r = res()
    await recordLogin({ user: { userId: 1, purpose: 'impersonation', impersonatedBy: 99 }, workspace: { id: 5 }, headers: {} }, r, jest.fn())
    expect(r.json).toHaveBeenCalledWith({ ok: true, skipped: 'impersonation' })
    expect(prisma.userLogin.create).not.toHaveBeenCalled()
    expect(prisma.workspaceDeletionRequest.updateMany).not.toHaveBeenCalled()
  })

  it('un ingreso real se registra y levanta la marca de inactividad', async () => {
    const r = res()
    await recordLogin({ user: { userId: 1 }, workspace: { id: 5 }, headers: {} }, r, jest.fn())
    expect(prisma.userLogin.create).toHaveBeenCalled()
    expect(prisma.workspaceDeletionRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 5, reason: 'inactivity', cancelledAt: null },
    }))
  })
})
