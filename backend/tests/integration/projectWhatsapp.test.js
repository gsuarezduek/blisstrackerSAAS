// WhatsApp por proyecto (Fase 4 del plan): /api/whatsapp-proyectos.
//  - Las tres llaves, en orden: flag del workspace, acceso por rol y la sección
//    prendida en el proyecto (404 PROJECT_MODULE_DISABLED).
//  - Leer y responder: cualquiera con las llaves. Configurar el bot y conectar
//    el número: el equipo del proyecto o un admin.
//  - Lo que es de Ventas (contactos, automatizaciones) no existe en un proyecto.
//  - La bandeja de todos los proyectos filtra por la sección y la privacidad.
//  - PATCH /projects/:id/modules: no se apaga WhatsApp con un número conectado.
//  - GET /api/nav/counts: whatsapp_proyectos = { n } solo con flag y acceso.
jest.mock('../../src/lib/chatChannels', () => ({ ensureProjectChannel: jest.fn().mockResolvedValue(undefined) }))

jest.mock('../../src/lib/prisma', () => ({
  workspace:            { findUnique: jest.fn() },
  workspaceMember:      { findUnique: jest.fn() },
  featureFlag:          { findUnique: jest.fn() },
  user:                 { findUnique: jest.fn() },
  project:              { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  projectMember:        { findUnique: jest.fn() },
  whatsappAccount:      { findFirst: jest.fn() },
  whatsappConversation: { findMany: jest.fn() },
  whatsappMessage:      { groupBy: jest.fn(), findFirst: jest.fn() },
  whatsappBotConfig:    { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  vacationRequest:      { count: jest.fn() },
  benefitBankRequest:   { count: jest.fn() },
  contentPiece:         { count: jest.fn() },
  financeTask:          { count: jest.fn() },
  $queryRaw:            jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10
const BASE           = `/api/whatsapp-proyectos/projects/${PROJECT_ID}`

function authHeader(role) {
  return `Bearer ${jwt.sign(
    { userId: 1, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Test', email: 't@t.com' },
    SECRET,
  )}`
}

/**
 * @param role         workspace role de quien pide
 * @param moduleAccess lo configurado en Preferencias → Módulos (null = default: solo admins)
 * @param flags        feature flags prendidos
 * @param project      lo que checkAccess lee del proyecto
 * @param member       ¿quien pide es del equipo del proyecto?
 */
function setup({ role = 'member', moduleAccess = { whatsapp_proyectos: { allMembers: true } }, flags = ['whatsapp_proyectos'], project = { isPrivate: false, whatsappEnabled: true }, member = false } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', disabledFeatureKeys: '[]', moduleAccess,
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({
    workspaceId: WORKSPACE_ID, userId: 1, role, active: true, teamRole: 'CM', extraTeamRoles: [],
  })
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({
    key: where.key, enabledGlobally: flags.includes(where.key), enabledWorkspaceIds: '[]',
  }))
  prisma.user.findUnique.mockResolvedValue({ sessionValidAfter: null })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  prisma.project.findUnique.mockResolvedValue(project)
  prisma.projectMember.findUnique.mockResolvedValue(member ? { projectId: PROJECT_ID, userId: 1 } : null)
}

const call = (method, path, role = 'member') =>
  request(app)[method](path).set('Authorization', authHeader(role)).set('X-Workspace', WORKSPACE_SLUG)

beforeEach(() => {
  jest.clearAllMocks()
  prisma.whatsappAccount.findFirst.mockResolvedValue(null)
  prisma.whatsappConversation.findMany.mockResolvedValue([])
  prisma.whatsappMessage.groupBy.mockResolvedValue([])
  prisma.whatsappBotConfig.findFirst.mockResolvedValue(null)
  prisma.whatsappMessage.findFirst.mockResolvedValue(null)
  prisma.$queryRaw.mockResolvedValue([{ n: 0 }])
})

describe('las tres llaves', () => {
  it('sin el flag del workspace: 403 FEATURE_NOT_ENABLED', async () => {
    setup({ flags: [] })
    const res = await call('get', '/api/whatsapp-proyectos/conversations')
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('FEATURE_NOT_ENABLED')
  })

  it('sin acceso por rol (por defecto, solo admins): 403', async () => {
    setup({ moduleAccess: null })
    const res = await call('get', '/api/whatsapp-proyectos/conversations')
    expect(res.status).toBe(403)
  })

  it('con la sección apagada en el proyecto: 404 PROJECT_MODULE_DISABLED, también para un admin', async () => {
    setup({ role: 'admin', project: { isPrivate: false, whatsappEnabled: false } })
    const res = await call('get', `${BASE}/account`, 'admin')
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('PROJECT_MODULE_DISABLED')
  })

  it('un proyecto privado del que no soy parte: 403 PROJECT_PRIVATE', async () => {
    setup({ project: { isPrivate: true, whatsappEnabled: true } })
    const res = await call('get', `${BASE}/conversations`)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('PROJECT_PRIVATE')
  })

  it('con las tres llaves, la cuenta es la del ámbito del proyecto', async () => {
    setup()
    prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 5, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, status: 'active' })
    const res = await call('get', `${BASE}/account`)
    expect(res.status).toBe(200)
    expect(prisma.whatsappAccount.findFirst.mock.calls[0][0].where).toMatchObject({ workspaceId: WORKSPACE_ID, projectId: PROJECT_ID })
    // Aviso de ecos (Configuración): nunca llegó un mensaje desde el celular.
    expect(res.body.hasReceivedEcho).toBe(false)
    expect(prisma.whatsappMessage.findFirst.mock.calls[0][0].where).toEqual({ senderType: 'app_echo', conversation: { accountId: 5 } })
    // Lo de Ventas no viaja.
    expect(res.body.clickToChat).toBeNull()
  })
})

describe('qué alcanza para cada cosa', () => {
  it('leer la config del bot: cualquiera con las llaves', async () => {
    setup()
    const res = await call('get', `${BASE}/bot`)
    expect(res.status).toBe(200)
    expect(prisma.whatsappBotConfig.findFirst.mock.calls[0][0].where).toEqual({ workspaceId: WORKSPACE_ID, projectId: PROJECT_ID })
  })

  it('configurar el bot, alguien que no es del equipo ni admin: 403', async () => {
    setup({ member: false })
    const res = await call('put', `${BASE}/bot`).send({ enabled: true })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('PROJECT_WRITE_REQUIRED')
    expect(prisma.whatsappBotConfig.create).not.toHaveBeenCalled()
  })

  it('configurar el bot, alguien del equipo: pasa', async () => {
    setup({ member: true })
    prisma.whatsappBotConfig.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }))
    const res = await call('put', `${BASE}/bot`).send({ enabled: true })
    expect(res.status).toBe(200)
    expect(prisma.whatsappBotConfig.create.mock.calls[0][0].data).toMatchObject({ workspaceId: WORKSPACE_ID, projectId: PROJECT_ID })
  })

  it('conectar o desconectar el número, alguien que no es del equipo: 403', async () => {
    setup({ member: false })
    expect((await call('post', `${BASE}/account`).send({})).status).toBe(403)
    expect((await call('delete', `${BASE}/account`)).status).toBe(403)
  })

  it('GET /access dice si quien mira puede configurar', async () => {
    setup({ member: true })
    expect((await call('get', `${BASE}/access`)).body).toEqual({ canConfigure: true })
    setup({ member: false })
    expect((await call('get', `${BASE}/access`)).body).toEqual({ canConfigure: false })
  })

  it('lo que es de Ventas no existe en un proyecto', async () => {
    setup({ role: 'admin' })
    expect((await call('get', `${BASE}/automation-rules`, 'admin')).status).toBe(404)
    expect((await call('patch', `${BASE}/conversations/3/contact`, 'admin').send({ contactId: 1 })).status).toBe(404)
    expect((await call('patch', `${BASE}/account/click-to-chat`, 'admin').send({})).status).toBe(404)
  })
})

describe('GET /api/whatsapp-proyectos/conversations (bandeja de todos los proyectos)', () => {
  it('solo proyectos con la sección prendida y que la persona puede ver; cada fila con su proyecto', async () => {
    setup()
    prisma.whatsappConversation.findMany.mockResolvedValue([{
      id: 3, phoneE164: '+5491100000000', contactId: null, messages: [], account: { project: { id: PROJECT_ID, name: 'Cliente' } },
    }])
    const res = await call('get', '/api/whatsapp-proyectos/conversations')
    expect(res.status).toBe(200)
    const where = prisma.whatsappConversation.findMany.mock.calls[0][0].where
    expect(where.account.project).toEqual({
      workspaceId: WORKSPACE_ID,
      whatsappEnabled: true,
      OR: [{ isPrivate: false }, { members: { some: { userId: 1 } } }],
    })
    expect(res.body[0].project).toEqual({ id: PROJECT_ID, name: 'Cliente' })
    expect(res.body[0].leadId).toBeNull()
  })

  it('un admin ve también los privados', async () => {
    setup({ role: 'admin' })
    await call('get', '/api/whatsapp-proyectos/conversations', 'admin')
    const where = prisma.whatsappConversation.findMany.mock.calls[0][0].where
    expect(where.account.project).toEqual({ workspaceId: WORKSPACE_ID, whatsappEnabled: true })
  })
})

describe('PATCH /api/projects/:id/modules — WhatsApp', () => {
  it('409 WHATSAPP_NUMBER_CONNECTED si se apaga con un número conectado', async () => {
    setup({ role: 'admin' })
    prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 5 })
    const res = await call('patch', `/api/projects/${PROJECT_ID}/modules`, 'admin').send({ whatsappEnabled: false })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('WHATSAPP_NUMBER_CONNECTED')
    expect(prisma.project.update).not.toHaveBeenCalled()
  })

  it('sin número conectado se apaga y se prende sin problema', async () => {
    setup({ role: 'admin' })
    prisma.project.update.mockImplementation(({ data }) => Promise.resolve(data))
    const off = await call('patch', `/api/projects/${PROJECT_ID}/modules`, 'admin').send({ whatsappEnabled: false })
    expect(off.status).toBe(200)
    const on = await call('patch', `/api/projects/${PROJECT_ID}/modules`, 'admin').send({ whatsappEnabled: true })
    expect(on.status).toBe(200)
    // Prender no mira el número.
    expect(prisma.whatsappAccount.findFirst).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/nav/counts — whatsapp_proyectos', () => {
  it('con flag y acceso informa los chats sin leer de los proyectos', async () => {
    setup()
    prisma.$queryRaw.mockResolvedValue([{ n: 4 }])
    const res = await call('get', '/api/nav/counts')
    expect(res.status).toBe(200)
    expect(res.body.modules.whatsapp_proyectos).toEqual({ n: 4 })
  })

  it('sin acceso al módulo la clave no viene', async () => {
    setup({ moduleAccess: null })
    const res = await call('get', '/api/nav/counts')
    expect(res.body.modules.whatsapp_proyectos).toBeUndefined()
  })
})
