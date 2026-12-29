/**
 * Seguimiento de propuestas sin respuesta (Ventas): cuándo arranca, se encadena, se
 * corta, se cierra solo y se configura. El cálculo de fechas está en tests/unit/proposalFollowup.test.js.
 */
jest.mock('../../src/lib/prisma', () => {
  const prisma = {
    workspace: { findUnique: jest.fn(), update: jest.fn() },
    featureFlag: { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    company: { findFirst: jest.fn() },
    lead: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
    leadAction: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() },
    leadActivity: { create: jest.fn() },
    notification: { create: jest.fn(), createMany: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
    task: { findMany: jest.fn(), deleteMany: jest.fn() },
  }
  prisma.$transaction = jest.fn(arg => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)))
  return prisma
})

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const app = require('../../src/app')
const { restartFromMessage } = require('../../src/services/proposalFollowup.service')
const { runWorkspaceProposalClose } = require('../../src/services/proposalClose.service')

const ON = { enabled: true, days: [7, 14] }

function mockWorkspace({ config = ON, role = 'admin' } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({
    id: 1, slug: 'bliss', status: 'active', name: 'Bliss', timezone: 'America/Argentina/Buenos_Aires',
    moduleAccess: { ventas: { allMembers: true, roles: [] } }, disabledFeatureKeys: '[]',
    salesProposalFollowup: config, salesTasksProjectId: null,
    members: [{ workspaceId: 1, userId: 1, role, teamRole: null, active: true }],
  })
}

function req(method, url, role = 'admin') {
  const token = jwt.sign({ userId: 1, workspaceId: 1, role, isSuperAdmin: false, name: 'T', email: 't@x.ar' }, process.env.JWT_SECRET)
  return request(app)[method](url).set('X-Workspace', 'bliss').set('Authorization', `Bearer ${token}`)
}

// El lead vive en memoria: así el servicio lee lo que el controller acaba de guardar.
let lead
function setLead(over = {}) {
  lead = {
    id: 1, workspaceId: 1, companyId: 1, primaryContactId: null, ownerId: 5, title: null, status: 'reunion',
    archived: false, convertedProjectId: null, proposalFollowupStartedAt: null, proposalRepliedAt: null,
    proposalCloseWarnedAt: null, proposalExtendedTo: null, actions: [],
    company: { id: 1, name: 'Acme' }, ...over,
  }
}
const inProposal = (over = {}) => setLead({ status: 'propuesta', proposalFollowupStartedAt: new Date(), ...over })
const PENDING = { id: 9, leadId: 1, status: 'pending', followupDay: 7, taskId: 33, dueAt: new Date('2027-01-05T12:00:00Z'), title: 'Seguimiento' }

beforeEach(() => {
  jest.resetAllMocks()
  prisma.$transaction.mockImplementation(arg => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)))
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'ventas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ active: true, role: 'member' })
  prisma.lead.findFirst.mockImplementation(async () => ({ ...lead }))
  prisma.lead.update.mockImplementation(async ({ data }) => Object.assign(lead, data))
  prisma.leadAction.create.mockResolvedValue({ id: 10 })
  prisma.leadAction.findMany.mockResolvedValue([])
  prisma.task.findMany.mockResolvedValue([])
  mockWorkspace()
  setLead()
})

const createdDays = () => prisma.leadAction.create.mock.calls.map(c => c[0].data.followupDay)

describe('pasar a Propuesta', () => {
  it('arranca el conteo y crea solo el primer seguimiento, para el responsable', async () => {
    const res = await req('patch', '/api/ventas/leads/1/status').send({ status: 'propuesta' })
    expect(res.status).toBe(200)
    expect(lead.proposalFollowupStartedAt).toBeInstanceOf(Date)
    expect(createdDays()).toEqual([7])
    expect(prisma.leadAction.create.mock.calls[0][0].data).toMatchObject({ leadId: 1, ownerId: 5 })
  })

  it('sin responsable pide uno y no cambia nada', async () => {
    setLead({ ownerId: null })
    const res = await req('patch', '/api/ventas/leads/1/status').send({ status: 'propuesta' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('OWNER_REQUIRED')
    expect(prisma.lead.update).not.toHaveBeenCalled()
  })

  it('con ownerId asigna al responsable y arranca, en un solo paso', async () => {
    setLead({ ownerId: null })
    const res = await req('patch', '/api/ventas/leads/1/status').send({ status: 'propuesta', ownerId: 8 })
    expect(res.status).toBe(200)
    expect(lead).toMatchObject({ status: 'propuesta', ownerId: 8 })
    expect(prisma.leadAction.create.mock.calls[0][0].data.ownerId).toBe(8)
  })

  it('con el seguimiento apagado no exige responsable ni crea nada', async () => {
    mockWorkspace({ config: {} })
    setLead({ ownerId: null })
    const res = await req('patch', '/api/ventas/leads/1/status').send({ status: 'propuesta' })
    expect(res.status).toBe(200)
    expect(lead.proposalFollowupStartedAt).toBeNull()
    expect(prisma.leadAction.create).not.toHaveBeenCalled()
  })

  it('reabrir un perdido archivado lo desarchiva', async () => {
    setLead({ status: 'perdido', archived: true, archivedReason: 'Sin respuesta' })
    await req('patch', '/api/ventas/leads/1/status').send({ status: 'propuesta' })
    expect(lead).toMatchObject({ status: 'propuesta', archived: false, archivedReason: null })
    expect(createdDays()).toEqual([7])
  })
})

describe('encadenado', () => {
  it('resolver el del día 7 crea el del 14', async () => {
    inProposal()
    prisma.leadAction.findFirst.mockResolvedValueOnce({ ...PENDING, taskId: null }).mockResolvedValue(null)
    await req('patch', '/api/ventas/leads/1/actions/9/resolve')
    expect(createdDays()).toEqual([14])
  })

  it('resolver el último no crea otro', async () => {
    inProposal()
    prisma.leadAction.findFirst.mockResolvedValueOnce({ ...PENDING, followupDay: 14, taskId: null }).mockResolvedValue(null)
    await req('patch', '/api/ventas/leads/1/actions/9/resolve')
    expect(createdDays()).toEqual([])
  })

  it('resolver una acción cargada a mano no toca el seguimiento', async () => {
    inProposal()
    prisma.leadAction.findFirst.mockResolvedValueOnce({ ...PENDING, followupDay: null, taskId: null }).mockResolvedValue(null)
    await req('patch', '/api/ventas/leads/1/actions/9/resolve')
    expect(createdDays()).toEqual([])
  })

  it('nunca deja dos pendientes', async () => {
    inProposal()
    prisma.leadAction.findFirst.mockResolvedValueOnce({ ...PENDING, taskId: null }).mockResolvedValue({ id: 11 })
    await req('patch', '/api/ventas/leads/1/actions/9/resolve')
    expect(createdDays()).toEqual([])
  })

  it('borrar un seguimiento pendiente lo saltea', async () => {
    inProposal()
    prisma.leadAction.findFirst.mockResolvedValueOnce(PENDING).mockResolvedValue(null)
    prisma.leadAction.findMany.mockResolvedValue([PENDING])
    await req('delete', '/api/ventas/leads/1/actions/9')
    expect(prisma.leadAction.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [9] } } })
    expect(createdDays()).toEqual([14])
  })
})

describe('cuándo se corta', () => {
  beforeEach(() => {
    inProposal()
    prisma.leadAction.findMany.mockResolvedValue([PENDING])
  })

  it('al salir de Propuesta borra la acción y su tarea sin tocar', async () => {
    prisma.task.findMany.mockResolvedValue([{ id: 33 }])
    await req('patch', '/api/ventas/leads/1/status').send({ status: 'ganado' })
    expect(prisma.leadAction.deleteMany).toHaveBeenCalled()
    expect(prisma.task.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [33] } } })
    expect(lead.proposalFollowupStartedAt).toBeNull()
  })

  it('no borra una tarea en la que ya se trabajó', async () => {
    await req('patch', '/api/ventas/leads/1/status').send({ status: 'ganado' })
    expect(prisma.leadAction.deleteMany).toHaveBeenCalled()
    expect(prisma.task.deleteMany).not.toHaveBeenCalled()
  })

  it('"Respondió" lo corta y queda en el historial', async () => {
    prisma.lead.updateMany.mockResolvedValue({ count: 1 })
    const res = await req('patch', '/api/ventas/leads/1/followup').send({ replied: true })
    expect(res.status).toBe(200)
    expect(prisma.leadAction.deleteMany).toHaveBeenCalled()
    expect(prisma.leadActivity.create.mock.calls[0][0].data).toMatchObject({ type: 'proposal_replied', userId: 1 })
  })

  it('retomar cuenta de nuevo desde hoy', async () => {
    const old = new Date('2026-01-01T12:00:00Z')
    inProposal({ proposalFollowupStartedAt: old, proposalRepliedAt: old })
    const res = await req('patch', '/api/ventas/leads/1/followup').send({ replied: false })
    expect(res.status).toBe(200)
    expect(lead.proposalRepliedAt).toBeNull()
    expect(lead.proposalFollowupStartedAt.getTime()).toBeGreaterThan(old.getTime())
    expect(createdDays()).toEqual([7])
  })

  it('cambiar el responsable le pasa el pendiente con la misma fecha', async () => {
    prisma.leadAction.findFirst.mockResolvedValue(PENDING)
    await req('patch', '/api/ventas/leads/1/owner').send({ ownerId: 8 })
    expect(prisma.leadAction.create.mock.calls[0][0].data).toMatchObject({ ownerId: 8, followupDay: 7, dueAt: PENDING.dueAt })
  })

  it('un fallo del seguimiento no rompe el cambio de estado', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    prisma.leadAction.findMany.mockRejectedValue(new Error('db'))
    const res = await req('patch', '/api/ventas/leads/1/status').send({ status: 'ganado' })
    expect(res.status).toBe(200)
    console.error.mockRestore()
  })
})

describe('WhatsApp entrante', () => {
  const old = new Date('2026-01-01T12:00:00Z')
  const message = () => restartFromMessage({ workspaceId: 1, leadId: 1 })
  beforeEach(() => {
    prisma.leadAction.findMany.mockResolvedValue([{ ...PENDING, followupDay: 14 }])
    prisma.lead.updateMany.mockImplementation(async ({ data }) => { Object.assign(lead, data); return { count: 1 } })
  })

  it('no corta: vuelve a contar desde hoy, para el responsable', async () => {
    inProposal({ proposalFollowupStartedAt: old })
    expect(await message()).toBe(true)
    expect(lead.proposalRepliedAt).toBeNull()
    expect(lead.proposalFollowupStartedAt.getTime()).toBeGreaterThan(old.getTime())
    expect(prisma.leadAction.deleteMany).toHaveBeenCalled()
    expect(createdDays()).toEqual([7])
    expect(prisma.leadAction.create.mock.calls[0][0].data.ownerId).toBe(5)
  })

  it('los demás mensajes del mismo día no rehacen nada', async () => {
    inProposal({ proposalFollowupStartedAt: old })
    await message()
    expect(await message()).toBe(false)
    expect(createdDays()).toEqual([7])
  })

  it('de dos mensajes simultáneos, uno solo reinicia', async () => {
    inProposal({ proposalFollowupStartedAt: old })
    prisma.lead.updateMany.mockResolvedValue({ count: 0 })
    expect(await message()).toBe(false)
    expect(prisma.leadAction.deleteMany).not.toHaveBeenCalled()
  })

  it('sin seguimiento en marcha no hace nada', async () => {
    prisma.lead.findFirst.mockResolvedValue(null)
    expect(await message()).toBe(false)
    expect(prisma.lead.updateMany).not.toHaveBeenCalled()
  })
})

describe('cierre automático', () => {
  const daysAgo = n => new Date(Date.now() - n * 86400000)
  const run = () => runWorkspaceProposalClose({ id: 1, timezone: 'America/Argentina/Buenos_Aires', salesProposalFollowup: ON })
  const notified = () => prisma.notification.createMany.mock.calls.flatMap(c => c[0].data)
  beforeEach(() => {
    prisma.lead.findMany.mockImplementation(async () => [{ ...lead }])
    prisma.lead.updateMany.mockImplementation(async ({ data }) => { Object.assign(lead, data); return { count: 1 } })
    prisma.workspaceMember.findFirst.mockResolvedValue({ userId: 5 })
  })

  it('primero avisa al responsable, y al otro día no repite', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(27) })
    expect(await run()).toEqual({ warned: 1, closed: 0 })
    expect(notified()).toEqual([expect.objectContaining({ userId: 5, leadId: 1, type: 'PROPOSAL_CLOSING', message: expect.stringContaining('Acme') })])
    expect(await run()).toEqual({ warned: 0, closed: 0 })
    expect(lead.status).toBe('propuesta')
  })

  it('después lo pasa a Perdido "Sin respuesta", lo archiva, avisa y queda en el historial', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(30), proposalCloseWarnedAt: daysAgo(3) })
    expect(await run()).toEqual({ warned: 0, closed: 1 })
    expect(lead).toMatchObject({
      status: 'perdido', lostReason: 'Sin respuesta', archived: true, archivedReason: 'Sin respuesta',
      proposalFollowupStartedAt: null, proposalCloseWarnedAt: null,
    })
    expect(notified()[0].type).toBe('PROPOSAL_CLOSED')
    expect(prisma.leadActivity.create.mock.calls.map(c => c[0].data.type)).toEqual(['status_changed', 'archived'])
  })

  it('si justo alguien lo cambió, no lo cierra ni avisa', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(30), proposalCloseWarnedAt: daysAgo(3) })
    prisma.lead.updateMany.mockResolvedValue({ count: 0 })
    expect(await run()).toEqual({ warned: 0, closed: 0 })
    expect(notified()).toEqual([])
    expect(prisma.leadActivity.create).not.toHaveBeenCalled()
  })

  it('sin un responsable activo avisa a los admins', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(27) })
    prisma.workspaceMember.findFirst.mockResolvedValue(null)
    prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }])
    await run()
    expect(notified().map(n => n.userId)).toEqual([1, 2])
  })

  it('si el cierre se corrió, el aviso anterior deja de valer', async () => {
    inProposal({
      proposalFollowupStartedAt: daysAgo(30), proposalCloseWarnedAt: daysAgo(3),
      actions: [{ status: 'pending', dueAt: daysAgo(-5), doneAt: null, followupDay: null }],
    })
    expect(await run()).toEqual({ warned: 0, closed: 0 })
    expect(lead).toMatchObject({ status: 'propuesta', proposalCloseWarnedAt: null })
  })

  it('dar más tiempo corre el cierre 15 días y saca el aviso', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(28), proposalCloseWarnedAt: daysAgo(1) })
    const before = (await req('get', '/api/ventas/leads/1')).body.proposalClose.date
    const res = await req('post', '/api/ventas/leads/1/followup/extend')
    expect(res.status).toBe(200)
    expect(new Date(res.body.proposalClose.date) - new Date(before)).toBe(15 * 86400000)
    expect(lead.proposalCloseWarnedAt).toBeNull()
    expect(prisma.leadActivity.create.mock.calls[0][0].data.type).toBe('proposal_extended')
  })

  it('no se le da más tiempo a un lead que no se va a cerrar solo', async () => {
    inProposal({ proposalRepliedAt: daysAgo(1) })
    expect((await req('post', '/api/ventas/leads/1/followup/extend')).status).toBe(409)
  })

  it('al cambiar el responsable, el nuevo va a recibir su propio aviso', async () => {
    inProposal({ proposalFollowupStartedAt: daysAgo(28), proposalCloseWarnedAt: daysAgo(1) })
    await req('patch', '/api/ventas/leads/1/owner').send({ ownerId: 8 })
    expect(lead.proposalCloseWarnedAt).toBeNull()
  })
})

describe('archivar un lead abierto', () => {
  it('con markLost lo cierra como Perdido con ese motivo', async () => {
    inProposal()
    const res = await req('patch', '/api/ventas/leads/1/archive').send({ archived: true, reason: 'Sin respuesta', markLost: true })
    expect(res.status).toBe(200)
    expect(lead).toMatchObject({ archived: true, status: 'perdido', lostReason: 'Sin respuesta', proposalFollowupStartedAt: null })
    expect(lead.lostAt).toBeInstanceOf(Date)
  })

  it('markLost sin motivo se rechaza', async () => {
    inProposal()
    const res = await req('patch', '/api/ventas/leads/1/archive').send({ archived: true, markLost: true })
    expect(res.status).toBe(400)
    expect(prisma.lead.update).not.toHaveBeenCalled()
  })

  it('sin markLost conserva el estado', async () => {
    inProposal()
    await req('patch', '/api/ventas/leads/1/archive').send({ archived: true })
    expect(lead).toMatchObject({ archived: true, status: 'propuesta' })
  })

  it('markLost no pisa un lead ya ganado', async () => {
    setLead({ status: 'ganado' })
    await req('patch', '/api/ventas/leads/1/archive').send({ archived: true, reason: 'x', markLost: true })
    expect(lead.status).toBe('ganado')
  })
})

describe('configuración', () => {
  it('prenderla arranca hoy los que ya están en Propuesta y avisa cuántos no tienen responsable', async () => {
    mockWorkspace({ config: {} })
    inProposal()
    prisma.lead.findMany.mockResolvedValue([{ id: 1 }])
    prisma.lead.count.mockResolvedValue(2)
    const res = await req('put', '/api/ventas/proposal-followup').send({ enabled: true, days: [14, 7] })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ enabled: true, days: [7, 14], started: 1, withoutOwner: 2 })
    expect(createdDays()).toEqual([7])
  })

  it('apagarla saca los pendientes', async () => {
    prisma.lead.findMany.mockResolvedValue([{ id: 1 }])
    prisma.leadAction.findMany.mockResolvedValue([PENDING])
    const res = await req('put', '/api/ventas/proposal-followup').send({ enabled: false, days: [7, 14] })
    expect(res.status).toBe(200)
    expect(prisma.leadAction.deleteMany).toHaveBeenCalled()
    expect(prisma.lead.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ proposalFollowupStartedAt: null }) }))
  })

  it('valida los días', async () => {
    const res = await req('put', '/api/ventas/proposal-followup').send({ enabled: true, days: [] })
    expect(res.status).toBe(400)
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  it('el cierre: por defecto 30, null lo apaga y no puede quedar pegado al último seguimiento', async () => {
    prisma.lead.findMany.mockResolvedValue([])
    prisma.lead.count.mockResolvedValue(0)
    const put = closeDay => req('put', '/api/ventas/proposal-followup').send({ enabled: true, days: [7, 14], closeDay })
    expect((await put(undefined)).body.closeDay).toBe(30)
    expect((await put(null)).body.closeDay).toBeNull()
    expect((await put(20)).status).toBe(400)
    expect((await put('30')).status).toBe(400)
  })

  it('un miembro la lee pero no la cambia', async () => {
    mockWorkspace({ role: 'member' })
    expect((await req('get', '/api/ventas/proposal-followup', 'member')).status).toBe(200)
    expect((await req('put', '/api/ventas/proposal-followup', 'member').send({ enabled: false, days: [7] })).status).toBe(403)
  })
})
