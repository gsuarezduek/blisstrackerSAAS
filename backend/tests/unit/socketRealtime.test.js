/**
 * Tiempo real (lib/socket.js) con sockets falsos, sin levantar un servidor.
 *
 * - voice:signal solo se reenvía entre dos sockets de la MISMA sala de voz. Antes
 *   `to` podía ser cualquier sala, incluso `workspace:<id>` de otra empresa.
 * - El handshake lee de la base la membresía activa, el rol y el estado del
 *   workspace; el `role` del JWT no cuenta.
 * - join-channel y voice:join usan el mismo criterio que las rutas HTTP
 *   (lib/chatChannelAccess.js), incluido el canal de un proyecto privado.
 * - Las bajas cortan los sockets por usuario y workspace.
 */
jest.mock('../../src/lib/prisma', () => ({
  user:          { findUnique: jest.fn() },
  workspace:     { findUnique: jest.fn() },
  chatChannel:   { findFirst: jest.fn(), findMany: jest.fn() },
  project:       { findUnique: jest.fn() },
  projectMember: { findUnique: jest.fn() },
}))

const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const {
  authenticateSocket, registerSocketHandlers, disconnectMemberSockets, disconnectUserSockets,
  revalidateChannelRooms, _test,
} = require('../../src/lib/socket')

let ioEmits
let disconnected
let allSockets = []
const fakeIo = {
  to: (room) => ({ emit: (event, payload) => ioEmits.push({ room, event, payload }) }),
  in: (room) => ({
    disconnectSockets: (close) => disconnected.push({ room, close }),
    fetchSockets: async () => allSockets.filter(s => s.rooms.has(room)),
  }),
}

let seq = 0
function fakeSocket({ userId = 1, workspaceId = 10, role = 'member', name = 'Ana' } = {}) {
  const id = `sock-${++seq}`
  const handlers = {}
  const s = {
    id,
    user: { userId, workspaceId, role, name },
    member: { role, active: true },
    data: {},
    rooms: new Set([id]),
    emitted: [],
    relayed: [],
    on: (event, fn) => { handlers[event] = fn },
    join: (room) => s.rooms.add(room),
    leave: (room) => s.rooms.delete(room),
    emit: (event, payload) => s.emitted.push({ event, payload }),
    to: (room) => ({ emit: (event, payload) => s.relayed.push({ room, event, payload }) }),
    fire: (event, arg) => handlers[event](arg),
  }
  s.data.access = { userId, member: s.member }
  registerSocketHandlers(s)
  allSockets.push(s)
  return s
}

const flush = () => new Promise(r => setImmediate(r))

beforeEach(() => {
  jest.clearAllMocks()
  ioEmits = []
  disconnected = []
  allSockets = []
  _test.voiceRooms.clear()
  _test.setIo(fakeIo)
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => console.warn.mockRestore())

const VOICE = { id: 7, medium: 'voice', isPrivate: false, projectId: null }

async function joinVoice(socket, channel = VOICE) {
  prisma.chatChannel.findFirst.mockResolvedValueOnce(channel)
  socket.fire('voice:join', channel.id)
  await flush()
}

describe('voice:signal', () => {
  test('se reenvía entre dos participantes de la misma sala', async () => {
    const a = fakeSocket({ userId: 1 })
    const b = fakeSocket({ userId: 2 })
    await joinVoice(a)
    await joinVoice(b)
    ioEmits = []

    b.fire('voice:signal', { to: a.id, signal: { type: 'offer', sdp: 'x' } })

    expect(ioEmits).toEqual([{ room: a.id, event: 'voice:signal', payload: { from: b.id, signal: { type: 'offer', sdp: 'x' } } }])
  })

  test('no se reenvía a una sala de workspace ni de usuario', async () => {
    const a = fakeSocket({ userId: 1 })
    const b = fakeSocket({ userId: 2 })
    await joinVoice(a)
    await joinVoice(b)
    ioEmits = []

    for (const to of ['workspace:99', 'user:5', 'channel:3', `voice:${VOICE.id}`]) {
      b.fire('voice:signal', { to, signal: { type: 'offer', sdp: 'x' } })
    }
    expect(ioEmits).toEqual([])
    expect(console.warn).toHaveBeenCalled()
  })

  test('no se reenvía a un socket de otra sala ni desde fuera de una sala', async () => {
    const a = fakeSocket({ userId: 1 })
    const otherRoom = fakeSocket({ userId: 3 })
    const outsider = fakeSocket({ userId: 4 })
    await joinVoice(a)
    await joinVoice(otherRoom, { ...VOICE, id: 8 })
    ioEmits = []

    otherRoom.fire('voice:signal', { to: a.id, signal: { type: 'offer' } })
    outsider.fire('voice:signal', { to: a.id, signal: { type: 'offer' } })
    expect(ioEmits).toEqual([])
  })

  test('una sala de otro workspace no habilita el reenvío', async () => {
    const a = fakeSocket({ userId: 1, workspaceId: 10 })
    await joinVoice(a)
    // Un socket de otra empresa que de algún modo quedara anotado en la sala.
    const intruder = fakeSocket({ userId: 9, workspaceId: 20 })
    _test.voiceRooms.get(VOICE.id).participants.set(intruder.id, { userId: 9, name: 'X', muted: false })
    intruder.data.voiceChannelId = VOICE.id
    ioEmits = []

    intruder.fire('voice:signal', { to: a.id, signal: { type: 'offer' } })
    expect(ioEmits).toEqual([])
  })

  test('`to` que no es texto se descarta', async () => {
    const a = fakeSocket()
    await joinVoice(a)
    ioEmits = []
    a.fire('voice:signal', { to: ['workspace:1'], signal: {} })
    a.fire('voice:signal', {})
    expect(ioEmits).toEqual([])
  })
})

describe('join-channel', () => {
  test('canal privado: un member no entra, un admin sí', async () => {
    const channel = { id: 3, isPrivate: true, projectId: null }
    const member = fakeSocket({ role: 'member' })
    const admin = fakeSocket({ role: 'admin' })

    prisma.chatChannel.findFirst.mockResolvedValue(channel)
    member.fire('join-channel', 3)
    admin.fire('join-channel', 3)
    await flush()

    expect(member.rooms.has('channel:3')).toBe(false)
    expect(admin.rooms.has('channel:3')).toBe(true)
  })

  test('canal de un proyecto privado: solo el equipo del proyecto o un admin', async () => {
    prisma.chatChannel.findFirst.mockResolvedValue({ id: 4, isPrivate: false, projectId: 50 })
    prisma.project.findUnique.mockResolvedValue({ isPrivate: true })
    prisma.projectMember.findUnique.mockImplementation(async ({ where }) => (
      where.projectId_userId.userId === 2 ? { id: 1 } : null
    ))

    const outsider = fakeSocket({ userId: 1 })
    const team = fakeSocket({ userId: 2 })
    outsider.fire('join-channel', 4)
    team.fire('join-channel', 4)
    await flush()

    expect(outsider.rooms.has('channel:4')).toBe(false)
    expect(team.rooms.has('channel:4')).toBe(true)
  })

  test('el canal se busca dentro del workspace del socket', async () => {
    prisma.chatChannel.findFirst.mockResolvedValue(null)
    const s = fakeSocket({ workspaceId: 10 })
    s.fire('join-channel', 4)
    await flush()
    expect(prisma.chatChannel.findFirst.mock.calls[0][0].where).toEqual({ id: 4, workspaceId: 10 })
    expect(s.rooms.has('channel:4')).toBe(false)
  })
})

describe('voice:join y chat:typing', () => {
  test('voice:join respeta el proyecto privado del canal', async () => {
    prisma.project.findUnique.mockResolvedValue({ isPrivate: true })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    const s = fakeSocket({ role: 'member' })
    await joinVoice(s, { ...VOICE, projectId: 50 })
    expect(s.rooms.has(`voice:${VOICE.id}`)).toBe(false)
    expect(_test.voiceRooms.has(VOICE.id)).toBe(false)
  })

  test('chat:typing solo desde quien está en la sala del canal', async () => {
    const s = fakeSocket()
    s.fire('chat:typing', 3)
    expect(s.relayed).toEqual([])

    s.join('channel:3')
    s.fire('chat:typing', 3)
    expect(s.relayed).toEqual([{ room: 'channel:3', event: 'chat:typing', payload: { channelId: 3, userId: 1, name: 'Ana' } }])
  })

  test('al conectar se une a la sala de su membresía', () => {
    const s = fakeSocket({ userId: 5, workspaceId: 10 })
    expect(s.rooms.has('member:10:5')).toBe(true)
    expect(s.rooms.has('user:5')).toBe(true)
    expect(s.rooms.has('workspace:10')).toBe(true)
  })
})

describe('handshake', () => {
  const sign = (claims = {}) => jwt.sign(
    { userId: 5, workspaceId: 10, role: 'admin', isSuperAdmin: false, name: 'Ana', email: 'a@t.com', ...claims },
    process.env.JWT_SECRET,
  )
  const handshake = (token) => ({ handshake: { auth: { token } }, data: {} })
  const workspaceRow = (member, status = 'active') => ({ id: 10, status, members: member ? [member] : [] })

  beforeEach(() => {
    prisma.user.findUnique.mockResolvedValue({ sessionValidAfter: null })
  })

  test('el rol sale de la base, no del JWT', async () => {
    prisma.workspace.findUnique.mockResolvedValue(workspaceRow({ role: 'member', active: true }))
    const s = handshake(sign({ role: 'admin' }))
    await authenticateSocket(s)
    expect(s.user.role).toBe('member')
    expect(s.member).toEqual({ role: 'member', active: true })
    // La misma identidad queda en `data`, que es lo que ve revalidateChannelRooms.
    expect(s.data.access).toEqual({ userId: 5, member: { role: 'member', active: true } })
    expect(prisma.workspace.findUnique.mock.calls[0][0].select.members.where).toEqual({ userId: 5 })
  })

  test('membresía desactivada o inexistente: rechaza', async () => {
    prisma.workspace.findUnique.mockResolvedValueOnce(workspaceRow({ role: 'member', active: false }))
    await expect(authenticateSocket(handshake(sign()))).rejects.toThrow()
    prisma.workspace.findUnique.mockResolvedValueOnce(workspaceRow(null))
    await expect(authenticateSocket(handshake(sign()))).rejects.toThrow()
    prisma.workspace.findUnique.mockResolvedValueOnce(null)
    await expect(authenticateSocket(handshake(sign()))).rejects.toThrow()
  })

  test('workspace suspendido o cancelado: rechaza', async () => {
    for (const status of ['suspended', 'cancelled']) {
      prisma.workspace.findUnique.mockResolvedValueOnce(workspaceRow({ role: 'owner', active: true }, status))
      await expect(authenticateSocket(handshake(sign()))).rejects.toThrow()
    }
  })

  test('sesión revocada (contraseña cambiada después del token): rechaza', async () => {
    prisma.user.findUnique.mockResolvedValue({ sessionValidAfter: new Date(Date.now() + 60_000) })
    prisma.workspace.findUnique.mockResolvedValue(workspaceRow({ role: 'member', active: true }))
    await expect(authenticateSocket(handshake(sign()))).rejects.toThrow()
  })

  test('sin token o con un token de propósito acotado: rechaza', async () => {
    await expect(authenticateSocket(handshake(undefined))).rejects.toThrow()
    await expect(authenticateSocket(handshake(sign({ purpose: 'mfa' })))).rejects.toThrow()
  })
})

describe('desconexión', () => {
  test('por membresía corta solo la sala de ese usuario en ese workspace', () => {
    disconnectMemberSockets(10, 5)
    expect(disconnected).toEqual([{ room: 'member:10:5', close: true }])
  })

  test('por usuario corta todas sus sesiones', () => {
    disconnectUserSockets(5)
    expect(disconnected).toEqual([{ room: 'user:5', close: true }])
  })

  test('sin servidor de sockets no hace nada', () => {
    _test.setIo(null)
    expect(() => { disconnectMemberSockets(10, 5); disconnectUserSockets(5) }).not.toThrow()
  })
})

describe('revalidateChannelRooms', () => {
  const room = 'channel:20'

  test('canal que pasa a privado: sale quien no es admin, se queda el admin', async () => {
    const ana = fakeSocket({ userId: 1, role: 'member' })
    const admin = fakeSocket({ userId: 2, role: 'admin' })
    ana.join(room); admin.join(room)
    prisma.chatChannel.findMany.mockResolvedValue([{ id: 20, isPrivate: true, projectId: null }])

    await revalidateChannelRooms({ id: 20 })

    expect(prisma.chatChannel.findMany.mock.calls[0][0].where).toEqual({ id: 20 })
    expect(ana.rooms.has(room)).toBe(false)
    expect(admin.rooms.has(room)).toBe(true)
  })

  test('canal de un proyecto privado: sale quien dejó el equipo, se queda quien sigue', async () => {
    const out = fakeSocket({ userId: 1 })
    const stays = fakeSocket({ userId: 3 })
    out.join(room); stays.join(room)
    prisma.chatChannel.findMany.mockResolvedValue([{ id: 20, isPrivate: false, projectId: 5 }])
    prisma.project.findUnique.mockResolvedValue({ isPrivate: true })
    prisma.projectMember.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(where.projectId_userId?.userId === 3 ? { id: 1 } : null))

    await revalidateChannelRooms({ projectId: 5 })

    expect(out.rooms.has(room)).toBe(false)
    expect(stays.rooms.has(room)).toBe(true)
  })

  test('un socket sin identidad en data sale', async () => {
    const s = fakeSocket()
    delete s.data.access
    s.join(room)
    prisma.chatChannel.findMany.mockResolvedValue([{ id: 20, isPrivate: false, projectId: null }])
    await revalidateChannelRooms({ id: 20 })
    expect(s.rooms.has(room)).toBe(false)
  })

  test('sin servidor (tests, arranque) no hace nada', async () => {
    _test.setIo(null)
    await expect(revalidateChannelRooms({ id: 20 })).resolves.toBeUndefined()
    expect(prisma.chatChannel.findMany).not.toHaveBeenCalled()
  })
})
