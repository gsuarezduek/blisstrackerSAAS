// WhatsApp y agentes (Fase 5 de "WhatsApp por proyecto"):
//  - Conectar y desconectar el número es de una persona: vía MCP, 403 HUMAN_ONLY
//    aunque el dueño del token pueda (y antes de chequear ese permiso).
//  - Cuando un agente prende/pausa el bot o le cambia el modelo o el tope, avisa
//    (WHATSAPP_BOT_CHANGED) al equipo del ámbito y al dueño del agente. Si lo
//    cambia una persona, o el agente toca otra cosa, no.
//  - POST /bot/documents/direct: la subida de documentos en JSON, para agentes.
jest.mock('../../src/lib/chatChannels', () => ({ ensureProjectChannel: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/whatsappBotDocument.service', () => ({
  uploadDocument: jest.fn(), listDocuments: jest.fn(), deleteDocument: jest.fn(),
}))

jest.mock('../../src/lib/prisma', () => ({
  workspace:            { findUnique: jest.fn() },
  workspaceMember:      { findUnique: jest.fn(), findMany: jest.fn() },
  featureFlag:          { findUnique: jest.fn() },
  user:                 { findUnique: jest.fn() },
  project:              { findFirst: jest.fn(), findUnique: jest.fn() },
  projectMember:        { findUnique: jest.fn(), findMany: jest.fn() },
  mcpToken:             { findUnique: jest.fn() },
  notification:         { createMany: jest.fn() },
  whatsappAccount:      { findFirst: jest.fn(), update: jest.fn() },
  whatsappConversation: { updateMany: jest.fn() },
  whatsappBotConfig:    { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  $transaction:         jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const botDocuments = require('../../src/services/whatsappBotDocument.service')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10
const BASE           = `/api/whatsapp-proyectos/projects/${PROJECT_ID}`

function authHeader({ role = 'member', agent = false } = {}) {
  return `Bearer ${jwt.sign({
    userId: 1, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Test', email: 't@t.com',
    ...(agent ? { mcpTokenId: 55 } : {}),
  }, SECRET)}`
}

function setup({ role = 'member', member = true } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', disabledFeatureKeys: '[]',
    moduleAccess: { whatsapp_proyectos: { allMembers: true } },
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({
    workspaceId: WORKSPACE_ID, userId: 1, role, active: true, teamRole: 'CM', extraTeamRoles: [],
  })
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({
    key: where.key, enabledGlobally: where.key === 'whatsapp_proyectos', enabledWorkspaceIds: '[]',
  }))
  prisma.user.findUnique.mockResolvedValue({ sessionValidAfter: null })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false, whatsappEnabled: true, name: 'Panadería Sol' })
  prisma.projectMember.findUnique.mockResolvedValue(member ? { projectId: PROJECT_ID, userId: 1 } : null)
}

const call = (method, path, opts) =>
  request(app)[method](path).set('Authorization', authHeader(opts)).set('X-Workspace', WORKSPACE_SLUG)

const SAVED = { id: 3, workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, enabled: false, model: 'haiku-5-5', monthlyCostCapUsd: null }

beforeEach(() => {
  jest.clearAllMocks()
  setup()
  prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 5, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, status: 'active' })
  prisma.whatsappBotConfig.findFirst.mockResolvedValue(SAVED)
  prisma.whatsappBotConfig.update.mockImplementation(({ data }) => Promise.resolve({ ...SAVED, ...data }))
  prisma.mcpToken.findUnique.mockResolvedValue({ label: 'Grok' })
  // Equipo del proyecto: 1 (el dueño del agente) y 2; los dos con acceso al módulo.
  prisma.projectMember.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }])
  prisma.workspaceMember.findMany.mockImplementation(({ where }) => Promise.resolve(
    where.userId?.in
      ? where.userId.in.map(userId => ({ userId }))
      : [{ userId: 1, role: 'member', teamRole: 'CM', extraTeamRoles: [] }, { userId: 2, role: 'member', teamRole: 'CM', extraTeamRoles: [] }],
  ))
  prisma.notification.createMany.mockResolvedValue({ count: 2 })
  prisma.$transaction.mockResolvedValue([])
})

describe('el número es de una persona (HUMAN_ONLY)', () => {
  it('un agente no conecta un número, aunque su dueño sea del equipo', async () => {
    const res = await call('post', `${BASE}/account`, { agent: true }).send({ phoneNumberId: '1', pluginId: 'p' })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('HUMAN_ONLY')
  })

  it('un agente no desconecta el número', async () => {
    const res = await call('delete', `${BASE}/account`, { agent: true })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('HUMAN_ONLY')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('una persona del equipo sí lo desconecta', async () => {
    const res = await call('delete', `${BASE}/account`)
    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('el chequeo es antes que el permiso: un agente de alguien sin permiso también ve HUMAN_ONLY', async () => {
    setup({ member: false })
    const res = await call('delete', `${BASE}/account`, { agent: true })
    expect(res.body.code).toBe('HUMAN_ONLY')
  })
})

describe('aviso cuando un agente cambia el bot (WHATSAPP_BOT_CHANGED)', () => {
  it('prender el bot avisa al equipo del proyecto y al dueño, con el nombre del agente', async () => {
    const res = await call('put', `${BASE}/bot`, { agent: true }).send({ ...SAVED, enabled: true })
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1)
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId).sort()).toEqual([1, 2])
    expect(data[0]).toMatchObject({ type: 'WHATSAPP_BOT_CHANGED', projectId: PROJECT_ID, actorId: null, workspaceId: WORKSPACE_ID })
    expect(data[0].message).toBe('El agente Grok prendió el bot en el WhatsApp de Panadería Sol')
  })

  it('cambiar el modelo y el tope van en un solo aviso', async () => {
    await call('put', `${BASE}/bot`, { agent: true }).send({ ...SAVED, model: 'sonnet-5-6', monthlyCostCapUsd: 20 })
    const { message } = prisma.notification.createMany.mock.calls[0][0].data[0]
    expect(message).toContain('cambió el modelo de Claude Haiku 5.5 a Claude Sonnet 5.6')
    expect(message).toContain('cambió el tope mensual de sin tope a USD 20')
  })

  it('si el agente solo edita el prompt, no avisa', async () => {
    const res = await call('put', `${BASE}/bot`, { agent: true }).send({ ...SAVED, prompt: 'Sos la panadería' })
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('si lo prende una persona, no avisa', async () => {
    const res = await call('put', `${BASE}/bot`).send({ ...SAVED, enabled: true })
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('si el aviso falla, la config igual queda guardada', async () => {
    prisma.notification.createMany.mockRejectedValue(new Error('db caída'))
    const res = await call('put', `${BASE}/bot`, { agent: true }).send({ ...SAVED, enabled: true })
    expect(res.status).toBe(200)
    expect(res.body.enabled).toBe(true)
  })
})

describe('POST /bot/documents/direct', () => {
  it('sube un texto como documento del bot del proyecto', async () => {
    botDocuments.uploadDocument.mockResolvedValue({ id: 9, originalName: 'precios.txt' })
    const res = await call('post', `${BASE}/bot/documents/direct`, { agent: true }).send({ name: 'precios.txt', content: 'Pan: $100' })
    expect(res.status).toBe(201)
    const arg = botDocuments.uploadDocument.mock.calls[0][0]
    expect(arg).toMatchObject({ workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, uploadedById: 1, originalName: 'precios.txt' })
    expect(arg.buffer.toString('utf8')).toBe('Pan: $100')
  })

  it('sin nombre: 400', async () => {
    const res = await call('post', `${BASE}/bot/documents/direct`, { agent: true }).send({ content: 'x' })
    expect(res.status).toBe(400)
    expect(botDocuments.uploadDocument).not.toHaveBeenCalled()
  })

  it('con dos fuentes a la vez: 400 de directUpload', async () => {
    const res = await call('post', `${BASE}/bot/documents/direct`, { agent: true }).send({ name: 'a.txt', content: 'x', url: 'https://x.com/a.txt' })
    expect(res.status).toBe(400)
  })

  it('alguien que no es del equipo ni admin no sube: 403', async () => {
    setup({ member: false })
    const res = await call('post', `${BASE}/bot/documents/direct`).send({ name: 'a.txt', content: 'x' })
    expect(res.status).toBe(403)
  })

  it('el error de validación del documento se devuelve tal cual', async () => {
    const err = new Error('El archivo no es un PDF, DOCX o TXT válido.'); err.status = 400
    botDocuments.uploadDocument.mockRejectedValue(err)
    const res = await call('post', `${BASE}/bot/documents/direct`, { agent: true }).send({ name: 'a.exe', contentBase64: Buffer.from('MZ..').toString('base64') })
    expect(res.status).toBe(400)
  })
})
