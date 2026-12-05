/**
 * Quién corta los sockets de una persona. El handshake de la reconexión vuelve a
 * leer la membresía (ver socketRealtime.test.js), así que cada cambio que quita
 * acceso tiene que forzar esa reconexión:
 * - cambio de rol de permisos  → sus sockets en ESE workspace
 * - desactivación del miembro  → sus sockets en ESE workspace
 * - cambio o reset de contraseña → todos sus sockets
 * - baja global desde SuperAdmin → todos sus sockets
 */
jest.mock('../../src/lib/socket', () => ({
  emitTo: jest.fn(),
  disconnectMemberSockets: jest.fn(),
  disconnectUserSockets: jest.fn(),
}))
jest.mock('../../src/lib/prisma', () => {
  const tx = {
    user:            { update: jest.fn() },
    workspaceMember: { update: jest.fn() },
    task:            { updateMany: jest.fn() },
    project:         { findMany: jest.fn().mockResolvedValue([]) },
    projectMember:   { deleteMany: jest.fn() },
    mcpToken:        { updateMany: jest.fn() },
    projectAgent:    { deleteMany: jest.fn() },
  }
  return {
    __tx: tx,
    user:               { findUnique: jest.fn(), update: jest.fn() },
    workspaceMember:    { findUnique: jest.fn(), updateMany: jest.fn() },
    userRole:           { findMany: jest.fn().mockResolvedValue([]) },
    passwordResetToken: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(async (arg) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg))),
  }
})
jest.mock('bcryptjs', () => ({ hash: jest.fn().mockResolvedValue('hashed'), compare: jest.fn().mockResolvedValue(true) }))
jest.mock('../../src/controllers/billing.controller', () => ({ syncSeatsToStripe: jest.fn().mockResolvedValue() }))
jest.mock('../../src/services/billingTier.service', () => ({ reconcileWorkspaceTier: jest.fn().mockResolvedValue() }))
jest.mock('../../src/services/googleCalendarRetention.service', () => ({ releaseCalendarConnection: jest.fn().mockResolvedValue() }))

const prisma = require('../../src/lib/prisma')
const { disconnectMemberSockets, disconnectUserSockets } = require('../../src/lib/socket')
const { updateMember, toggleMemberActive } = require('../../src/controllers/workspace/members.controller')
const { changePassword } = require('../../src/controllers/profile.controller')
const { resetPassword } = require('../../src/controllers/auth.controller')
const { toggleUserActive } = require('../../src/controllers/superadmin/users.controller')

function fakeRes() {
  const res = { statusCode: 200, body: null }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; return res }
  return res
}
const next = jest.fn((err) => { throw err })
const MEMBER = { workspaceId: 10, userId: 5, role: 'admin', active: true, teamRole: null, extraTeamRoles: [] }
const adminReq = (extra) => ({
  workspace: { id: 10, timezone: 'America/Argentina/Buenos_Aires' },
  workspaceMember: { role: 'owner' },
  user: { userId: 1 },
  ...extra,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.user.findUnique.mockResolvedValue({ id: 5, name: 'Ana', email: 'a@t.com', avatar: null })
})

describe('miembros del workspace', () => {
  test('cambiar el rol de permisos corta sus sockets en este workspace', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue(MEMBER)
    const res = fakeRes()
    await updateMember(adminReq({ params: { userId: '5' }, body: { memberRole: 'member' } }), res, next)
    expect(res.statusCode).toBe(200)
    expect(disconnectMemberSockets).toHaveBeenCalledWith(10, 5)
    expect(disconnectUserSockets).not.toHaveBeenCalled()
  })

  test('editar otra cosa (o mandar el mismo rol) no corta nada', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue(MEMBER)
    await updateMember(adminReq({ params: { userId: '5' }, body: { workStartTime: '09:00', memberRole: 'admin' } }), fakeRes(), next)
    expect(disconnectMemberSockets).not.toHaveBeenCalled()
  })

  test('desactivar corta sus sockets en este workspace; reactivar no', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue(MEMBER)
    await toggleMemberActive(adminReq({ params: { userId: '5' }, body: {} }), fakeRes(), next)
    expect(disconnectMemberSockets).toHaveBeenCalledWith(10, 5)

    disconnectMemberSockets.mockClear()
    prisma.workspaceMember.findUnique.mockResolvedValue({ ...MEMBER, active: false })
    await toggleMemberActive(adminReq({ params: { userId: '5' }, body: {} }), fakeRes(), next)
    expect(disconnectMemberSockets).not.toHaveBeenCalled()
  })
})

describe('contraseña', () => {
  test('cambiarla desde el perfil corta todos sus sockets, después de responder', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 5, name: 'Ana', email: 'a@t.com', password: 'h', totpSecret: null, isSuperAdmin: false })
    const res = fakeRes()
    res.json = jest.fn((b) => {
      expect(disconnectUserSockets).not.toHaveBeenCalled()
      res.body = b
      return res
    })
    await changePassword({
      user: { userId: 5 }, workspace: { id: 10 }, workspaceMember: { role: 'member', teamRole: null },
      body: { currentPassword: 'Vieja12345', newPassword: 'Nueva12345x' },
    }, res, next)
    expect(res.body.token).toBeTruthy()
    expect(disconnectUserSockets).toHaveBeenCalledWith(5)
  })

  test('el reset por mail corta todos sus sockets', async () => {
    prisma.passwordResetToken.findUnique.mockResolvedValue({ id: 3, userId: 5, used: false, expiresAt: new Date(Date.now() + 60_000) })
    prisma.user.findUnique.mockResolvedValue({ id: 5, name: 'Ana', email: 'a@t.com', password: 'h', totpSecret: null })
    const res = fakeRes()
    await resetPassword({ body: { token: 'tok', password: 'Nueva12345x' } }, res, next)
    expect(res.statusCode).toBe(200)
    expect(disconnectUserSockets).toHaveBeenCalledWith(5)
  })
})

describe('SuperAdmin', () => {
  test('la baja global corta todos sus sockets; el alta no', async () => {
    prisma.workspaceMember.updateMany.mockResolvedValue({ count: 2 })
    await toggleUserActive({ params: { id: '5' }, body: { active: false } }, fakeRes(), next)
    expect(disconnectUserSockets).toHaveBeenCalledWith(5)

    disconnectUserSockets.mockClear()
    await toggleUserActive({ params: { id: '5' }, body: { active: true } }, fakeRes(), next)
    expect(disconnectUserSockets).not.toHaveBeenCalled()
  })
})
