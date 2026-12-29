/**
 * Seguimiento de propuestas sin respuesta (Ventas): cuándo arranca, se encadena, se
 * corta y se configura. El cálculo de fechas está en tests/unit/proposalFollowup.test.js.
 */
jest.mock('../../src/lib/prisma', () => {
  const prisma = {
    workspace: { findUnique: jest.fn(), update: jest.fn() },
    featureFlag: { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    company: { findFirst: jest.fn() },
    lead: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
    leadAction: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() },
    leadActivity: { create: jest.fn() },
    notification: { create: jest.fn(), deleteMany: jest.fn() },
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
    expect(prisma.lead.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { proposalFollowupStartedAt: null, proposalRepliedAt: null } }))
  })

  it('valida los días', async () => {
    const res = await req('put', '/api/ventas/proposal-followup').send({ enabled: true, days: [] })
    expect(res.status).toBe(400)
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  it('un miembro la lee pero no la cambia', async () => {
    mockWorkspace({ role: 'member' })
    expect((await req('get', '/api/ventas/proposal-followup', 'member')).status).toBe(200)
    expect((await req('put', '/api/ventas/proposal-followup', 'member').send({ enabled: false, days: [7] })).status).toBe(403)
  })
})
