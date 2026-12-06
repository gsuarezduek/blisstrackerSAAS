/**
 * El permiso de un canal se mira al unirse a `channel:<id>`. Cuando cambia después,
 * estos tres caminos piden revalidar la sala (revalidateChannelRooms, probado en
 * socketRealtime.test.js) para que quien perdió el acceso deje de recibir en vivo:
 * - un canal que pasa a privado;
 * - un proyecto que pasa a privado (su canal);
 * - alguien que sale del equipo de un proyecto (por PUT /:id/team o PUT /:id).
 */
jest.mock('../../src/lib/socket', () => ({
  emitTo: jest.fn(),
  revalidateChannelRooms: jest.fn().mockResolvedValue(),
}))
jest.mock('../../src/lib/prisma', () => ({
  chatChannel:   { findFirst: jest.fn(), update: jest.fn() },
  project:       { update: jest.fn(), findUnique: jest.fn() },
  task:          { findMany: jest.fn().mockResolvedValue([]) },
  projectMember: { findMany: jest.fn().mockResolvedValue([]) },
  $transaction:  jest.fn(async (ops) => Promise.all(ops)),
}))
jest.mock('../../src/services/projectTeam.service', () => ({
  planTeamChange: jest.fn(),
  teamWrites: jest.fn(() => []),
  notifyAddedMembers: jest.fn().mockResolvedValue(),
}))

const prisma = require('../../src/lib/prisma')
const { revalidateChannelRooms } = require('../../src/lib/socket')
const { planTeamChange } = require('../../src/services/projectTeam.service')
const { updateChannelPrivacy } = require('../../src/controllers/chat.controller')
const { setPrivacy, updateTeam } = require('../../src/controllers/projects/projects.controller')

function fakeRes() {
  const res = { statusCode: 200 }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; return res }
  return res
}
const next = jest.fn((err) => { throw err })
const adminReq = (extra) => ({
  workspace: { id: 10 },
  workspaceMember: { role: 'admin' },
  user: { userId: 1 },
  ...extra,
})
const emptyPlan = { addMemberIds: [], removeMemberIds: [], addAgentIds: [], removeAgentIds: [] }

beforeEach(() => jest.clearAllMocks())

describe('canal que cambia de privacidad', () => {
  test('a privado: revalida la sala', async () => {
    prisma.chatChannel.findFirst.mockResolvedValue({ id: 20 })
    prisma.chatChannel.update.mockResolvedValue({ id: 20, isPrivate: true })
    await updateChannelPrivacy(adminReq({ params: { id: '20' }, body: { isPrivate: true } }), fakeRes(), next)
    expect(revalidateChannelRooms).toHaveBeenCalledWith({ id: 20 })
  })

  test('a público: no hace falta', async () => {
    prisma.chatChannel.findFirst.mockResolvedValue({ id: 20 })
    prisma.chatChannel.update.mockResolvedValue({ id: 20, isPrivate: false })
    await updateChannelPrivacy(adminReq({ params: { id: '20' }, body: { isPrivate: false } }), fakeRes(), next)
    expect(revalidateChannelRooms).not.toHaveBeenCalled()
  })
})

describe('proyecto que pasa a privado', () => {
  test('revalida el canal del proyecto', async () => {
    prisma.project.update.mockResolvedValue({ id: 5, isPrivate: true })
    const res = fakeRes()
    await setPrivacy(adminReq({ project: { id: 5 }, body: { isPrivate: true } }), res, next)
    expect(res.statusCode).toBe(200)
    expect(revalidateChannelRooms).toHaveBeenCalledWith({ projectId: 5 })
  })
})

describe('equipo del proyecto', () => {
  test('sacar a alguien revalida el canal', async () => {
    planTeamChange.mockResolvedValue({ ...emptyPlan, removeMemberIds: [7] })
    prisma.project.findUnique.mockResolvedValue({ id: 5, name: 'P' })
    await updateTeam(adminReq({ project: { id: 5 }, body: { memberIds: [1] } }), fakeRes(), next)
    expect(revalidateChannelRooms).toHaveBeenCalledWith({ projectId: 5 })
  })

  test('solo sumar: no revalida', async () => {
    planTeamChange.mockResolvedValue({ ...emptyPlan, addMemberIds: [8] })
    prisma.project.findUnique.mockResolvedValue({ id: 5, name: 'P' })
    await updateTeam(adminReq({ project: { id: 5 }, body: { memberIds: [1, 8] } }), fakeRes(), next)
    expect(revalidateChannelRooms).not.toHaveBeenCalled()
  })
})
