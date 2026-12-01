// Mailing fase 3: un agente (vía MCP) lanza, programa, reanuda y cancela campañas
// igual que una persona del equipo, y cuando lanza o programa se avisa al equipo
// del proyecto y a su dueño (MAILING_LAUNCHED); y el reenvío a quienes no abrieron
// solo sale de una campaña terminada.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
  projectMember:   { findUnique: jest.fn(), findMany: jest.fn() },
  project:         { findFirst: jest.fn(), findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
  mailingCampaign: { findFirst: jest.fn(), updateMany: jest.fn(), update: jest.fn(), create: jest.fn() },
  mailingConfig:   { findUnique: jest.fn() },
  mailingSend:     { count: jest.fn(), updateMany: jest.fn() },
  mcpToken:        { findUnique: jest.fn() },
  notification:    { createMany: jest.fn() },
}))
jest.mock('../../src/services/mailing/dispatcher', () => ({
  ...jest.requireActual('../../src/services/mailing/dispatcher'),
  readinessProblems: jest.fn(() => []),
  launchCampaign:    jest.fn(() => Promise.resolve({ recipients: 1234 })),
}))

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const dispatcher = require('../../src/services/mailing/dispatcher')
const app = require('../../src/app')

const BASE = '/api/marketing/projects/7/mailing/campaigns/9'

function req(method, url, { agent = false } = {}) {
  const token = jwt.sign({
    userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'A', email: 'a@t.com',
    ...(agent ? { mcpTokenId: 55 } : {}),
  }, process.env.JWT_SECRET)
  return request(app)[method](url).set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
}

beforeEach(() => {
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'bliss', status: 'active', name: 'B', disabledFeatureKeys: '[]', members: [{ workspaceId: 1, userId: 1, role: 'admin', active: true }] })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'admin', active: true })
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({ key: where.key, enabledGlobally: true, enabledWorkspaceIds: '[]' }))
  prisma.project.findFirst.mockResolvedValue({ id: 7 })
  prisma.project.findUnique.mockResolvedValue({ name: 'Cliente X', isPrivate: false, marketingEnabled: true, contenidoEnabled: true })
})

describe('un agente lanza campañas', () => {
  const DRAFT = { id: 9, projectId: 7, status: 'draft', name: 'Black Friday' }

  beforeEach(() => {
    prisma.mailingCampaign.findFirst.mockResolvedValue(DRAFT)
    prisma.mailingConfig.findUnique.mockResolvedValue({ projectId: 7, status: 'active', fromEmail: 'hola@cliente.com' })
    prisma.mcpToken.findUnique.mockResolvedValue({ label: 'Grok' })
    // Equipo del proyecto: 2 y 3 (3 ya no está activo en el workspace); 1 es el dueño del agente.
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 2 }, { userId: 3 }])
    prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }])
    prisma.notification.createMany.mockResolvedValue({ count: 2 })
  })

  it('lanza ahora y avisa al equipo activo del proyecto y al dueño del agente', async () => {
    const res = await req('post', `${BASE}/launch`, { agent: true }).send({})
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'sending', recipients: 1234 })
    expect(dispatcher.launchCampaign).toHaveBeenCalledWith(9)
    expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: 1, userId: { in: [2, 3, 1] }, active: true })
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId)).toEqual([1, 2])
    expect(data[0]).toMatchObject({ type: 'MAILING_LAUNCHED', projectId: 7, actorId: null, workspaceId: 1 })
    expect(data[0].message).toContain('Grok')
    expect(data[0].message).toContain('Black Friday')
    expect(data[0].message).toContain('Cliente X')
    expect(data[0].message).toMatch(/1\.234 contactos/)
  })

  it('programa a futuro y el aviso dice "programó", sin lanzar todavía', async () => {
    prisma.mailingCampaign.update.mockResolvedValue({})
    const at = new Date(Date.now() + 2 * 86400000).toISOString()
    const res = await req('post', `${BASE}/launch`, { agent: true }).send({ scheduledAt: at })
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('scheduled')
    expect(dispatcher.launchCampaign).not.toHaveBeenCalled()
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toMatch(/programó/)
  })

  it('si la campaña no está lista, 400 con los problemas y sin aviso', async () => {
    dispatcher.readinessProblems.mockReturnValueOnce(['Falta el asunto'])
    const res = await req('post', `${BASE}/launch`, { agent: true }).send({})
    expect(res.status).toBe(400)
    expect(res.body.problems).toEqual(['Falta el asunto'])
    expect(dispatcher.launchCampaign).not.toHaveBeenCalled()
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('cuando lanza una persona no se avisa', async () => {
    const res = await req('post', `${BASE}/launch`).send({})
    expect(res.status).toBe(200)
    expect(dispatcher.launchCampaign).toHaveBeenCalledWith(9)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('si el aviso falla, la respuesta no cambia (la campaña ya salió)', async () => {
    prisma.notification.createMany.mockRejectedValueOnce(new Error('db caída'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await req('post', `${BASE}/launch`, { agent: true }).send({})
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('sending')
    spy.mockRestore()
  })

  it.each([
    ['pause', 'sending', 'paused'],
    ['resume', 'paused', 'sending'],
    ['cancel', 'sending', 'cancelled'],
  ])('%s vía MCP también', async (action, from, to) => {
    prisma.mailingCampaign.findFirst.mockResolvedValue({ id: 9, projectId: 7, status: from })
    prisma.mailingCampaign.updateMany.mockResolvedValue({ count: 1 })
    prisma.mailingSend.updateMany.mockResolvedValue({ count: 0 })
    const res = await req('post', `${BASE}/${action}`, { agent: true })
    expect(res.status).toBe(200)
    expect(res.body.status).toBe(to)
  })
})

describe('reenvío a quienes no abrieron', () => {
  it('solo de una campaña terminada', async () => {
    prisma.mailingCampaign.findFirst.mockResolvedValue({ id: 9, projectId: 7, status: 'sending' })
    const res = await req('post', `${BASE}/resend-non-openers`)
    expect(res.status).toBe(409)
    expect(prisma.mailingCampaign.create).not.toHaveBeenCalled()
  })

  it('arma un borrador que apunta a la original, con su contenido', async () => {
    prisma.mailingCampaign.findFirst.mockResolvedValue({ id: 9, projectId: 7, status: 'sent', name: 'Octubre', subject: 'Hola', preheader: null, blocks: [{ type: 'divider' }] })
    prisma.mailingSend.count.mockResolvedValue(420)
    prisma.mailingCampaign.create.mockImplementation(({ data }) => Promise.resolve({ id: 10, ...data }))
    const res = await req('post', `${BASE}/resend-non-openers`)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ id: 10, resendOfId: 9, audience: 420 })
    expect(prisma.mailingCampaign.create.mock.calls[0][0].data).toMatchObject({ resendOfId: 9, subject: 'Hola', blocks: [{ type: 'divider' }] })
    // La audiencia: los que la recibieron, no abrieron ni hicieron clic, y siguen suscriptos.
    expect(prisma.mailingSend.count).toHaveBeenCalledWith({ where: {
      campaignId: 9, status: { in: ['sent', 'delivered'] }, firstOpenedAt: null, firstClickedAt: null, contact: { status: 'subscribed' },
    } })
  })
})
