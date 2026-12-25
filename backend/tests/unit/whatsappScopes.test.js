// WhatsApp por ámbito (Fase 3 del plan): Ventas (projectId null) o un proyecto.
//  - lib/whatsappScope.js: criterio único de qué es de qué ámbito.
//  - middleware/whatsappScope.js: req.waScope con la cuenta activa del ámbito.
//  - assertConversation: una conversación de otro ámbito es 404.
//  - webhook: la cuenta sale de phone_number_id (WABA de respaldo), un número
//    desconectado no recibe nada y la firma se verifica por cuenta.
//  - account.controller: un número por ámbito, Webhook Secret obligatorio al
//    conectar, desconexión suave.
jest.mock('../../src/lib/prisma', () => ({
  whatsappAccount:      { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), create: jest.fn() },
  whatsappConversation: { findFirst: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
  whatsappMessage:      { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn() },
  whatsappBotConfig:    { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  projectMember:        { findMany: jest.fn() },
  workspaceMember:      { findMany: jest.fn() },
  workspace:            { findUnique: jest.fn() },
  featureFlag:          { findUnique: jest.fn() },
  project:              { findFirst: jest.fn() },
  contact:              { findFirst: jest.fn() },
  lead:                 { findFirst: jest.fn() },
  $transaction:         jest.fn(ops => Promise.all(ops)),
}))
jest.mock('../../src/lib/whatsappProvider', () => ({ getProvider: jest.fn(), decryptAccount: jest.fn(a => a) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/lib/encryption', () => ({ encrypt: jest.fn(v => `enc:${v}`) }))
jest.mock('../../src/services/whatsappMedia.service', () => ({ downloadInboundMedia: jest.fn() }))
jest.mock('../../src/services/whatsappBot.service', () => ({ handleInboundForBot: jest.fn().mockResolvedValue() }))
jest.mock('../../src/services/whatsappBotRules.service', () => ({ stopBotOnHumanReply: jest.fn() }))
jest.mock('../../src/services/whatsappNotify.service', () => ({ notifyWhatsappConversation: jest.fn(), salesRecipientIds: jest.fn().mockResolvedValue([1, 2]) }))
jest.mock('../../src/services/whatsappWebhookHealth.service', () => ({ markWebhookAlive: jest.fn(), markBadSignature: jest.fn(), handleAccountUpdate: jest.fn() }))
jest.mock('../../src/services/whatsappAppActivity.service', () => ({ markAppActivity: jest.fn() }))
jest.mock('../../src/services/whatsappAttribution.service', () => ({
  attributeInboundMessage: jest.fn(), DEFAULT_CLICK_MESSAGE: '', clickToChatPhone: jest.fn(), clickToChatMessage: jest.fn(),
}))
jest.mock('../../src/controllers/ventas/_shared', () => ({ logLeadEvent: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { getProvider } = require('../../src/lib/whatsappProvider')
const { emitTo } = require('../../src/lib/socket')
const { notifyWhatsappConversation } = require('../../src/services/whatsappNotify.service')
const { markBadSignature, handleAccountUpdate } = require('../../src/services/whatsappWebhookHealth.service')
const scope = require('../../src/lib/whatsappScope')
const { projectWhatsappScope, salesWhatsappScope } = require('../../src/middleware/whatsappScope')
const { assertConversation } = require('../../src/controllers/whatsapp/_shared')
const { handleChakraWebhook } = require('../../src/webhooks/whatsapp.webhook')
const account = require('../../src/controllers/whatsapp/account.controller')

function makeRes() {
  const res = {}
  res.status = jest.fn(() => res)
  res.json = jest.fn(() => res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('lib/whatsappScope', () => {
  it('la cuenta activa es la del ámbito y no una desconectada', async () => {
    await scope.activeAccount(1, null)
    expect(prisma.whatsappAccount.findFirst.mock.calls[0][0]).toMatchObject({
      where: { workspaceId: 1, projectId: null, status: { not: 'disconnected' } },
    })
    await scope.activeAccount(1, '7')
    expect(prisma.whatsappAccount.findFirst.mock.calls[1][0].where.projectId).toBe(7)
  })

  it('las conversaciones del ámbito se filtran por el proyecto de su cuenta', () => {
    expect(scope.conversationScopeWhere(1, null)).toEqual({ workspaceId: 1, account: { projectId: null } })
    expect(scope.conversationScopeWhere(1, 7)).toEqual({ workspaceId: 1, account: { projectId: 7 } })
  })

  it('upsertBotConfig crea la del ámbito o actualiza la que había', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValueOnce(null)
    await scope.upsertBotConfig(1, 7, { enabled: true })
    expect(prisma.whatsappBotConfig.create).toHaveBeenCalledWith({ data: { workspaceId: 1, projectId: 7, enabled: true } })

    prisma.whatsappBotConfig.findFirst.mockResolvedValueOnce({ id: 4 })
    await scope.upsertBotConfig(1, null, { enabled: false })
    expect(prisma.whatsappBotConfig.update).toHaveBeenCalledWith({ where: { id: 4 }, data: { enabled: false } })
  })

  it('upsertBotConfig: si otro pedido la creó a la vez (índice parcial), actualiza esa', async () => {
    prisma.whatsappBotConfig.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 9 })
    prisma.whatsappBotConfig.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }))
    await scope.upsertBotConfig(1, null, { enabled: true })
    expect(prisma.whatsappBotConfig.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { enabled: true } })
  })

  it('se responde por la cuenta de la conversación, y no si está desconectada', async () => {
    prisma.whatsappAccount.findUnique.mockResolvedValueOnce({ id: 5, status: 'active', pluginId: 'p' })
    expect((await scope.sendingAccountFor({ accountId: 5 })).account.id).toBe(5)
    expect(prisma.whatsappAccount.findUnique).toHaveBeenCalledWith({ where: { id: 5 } })

    prisma.whatsappAccount.findUnique.mockResolvedValueOnce({ id: 5, status: 'disconnected', pluginId: 'p' })
    expect((await scope.sendingAccountFor({ accountId: 5 })).error.body.code).toBe('WHATSAPP_ACCOUNT_DISCONNECTED')
  })

  it('los avisos de un proyecto van a su equipo activo con acceso al módulo; los de Ventas, al equipo comercial', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ moduleAccess: { whatsapp_proyectos: { allMembers: false, roles: ['CM'], userIds: [] } } })
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 3 }, { userId: 4 }, { userId: 9 }])
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 3, role: 'member', teamRole: 'CM' },
      { userId: 4, role: 'member', teamRole: 'DESIGNER' }, // del equipo, sin acceso al módulo
      { userId: 5, role: 'admin' },                        // admin que no es del equipo
      // 9: del equipo pero inactivo en el workspace (no viene)
    ])
    expect(await scope.scopeRecipientIds(1, 7)).toEqual([3])
    expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 1, active: true })
    expect(await scope.scopeRecipientIds(1, null)).toEqual([1, 2])
  })

  it('si nadie del equipo del proyecto tiene acceso al módulo, avisa a los admins', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ moduleAccess: null }) // default: allMembers false
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 4 }])
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 4, role: 'member', teamRole: 'DESIGNER' },
      { userId: 5, role: 'admin' },
      { userId: 6, role: 'owner' },
    ])
    expect(await scope.scopeRecipientIds(1, 7)).toEqual([5, 6])
  })

  it('isScopeActive: Ventas siempre; un proyecto necesita el flag del workspace y la sección prendida', async () => {
    expect(await scope.isScopeActive(1, null)).toBe(true)
    expect(prisma.featureFlag.findUnique).not.toHaveBeenCalled()

    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'whatsapp_proyectos', enabledGlobally: false, enabledWorkspaceIds: '[1]' })
    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '[]' })
    prisma.project.findFirst.mockResolvedValue({ whatsappEnabled: true })
    const cache = new Map()
    expect(await scope.isScopeActive(1, 7, cache)).toBe(true)
    expect(prisma.project.findFirst.mock.calls[0][0].where).toEqual({ id: 7, workspaceId: 1 })
    // La segunda vez sale de la caché del cron.
    expect(await scope.isScopeActive(1, 7, cache)).toBe(true)
    expect(prisma.project.findFirst).toHaveBeenCalledTimes(1)

    prisma.project.findFirst.mockResolvedValue({ whatsappEnabled: false })
    expect(await scope.isScopeActive(1, 7)).toBe(false)

    prisma.project.findFirst.mockResolvedValue({ whatsappEnabled: true })
    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '["whatsapp_proyectos"]' })
    expect(await scope.isScopeActive(1, 7)).toBe(false)

    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '[]' })
    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'whatsapp_proyectos', enabledGlobally: false, enabledWorkspaceIds: '[2]' })
    expect(await scope.isScopeActive(1, 7)).toBe(false)
  })
})

describe('middleware/whatsappScope', () => {
  it('Ventas: projectId null y su cuenta activa', async () => {
    prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 2 })
    const req = { workspace: { id: 1 }, params: {} }
    const next = jest.fn()
    await salesWhatsappScope(req, makeRes(), next)
    expect(req.waScope).toEqual({ workspaceId: 1, projectId: null, account: { id: 2 } })
    expect(next).toHaveBeenCalledWith()
  })

  it('un proyecto de otro workspace es 404', async () => {
    prisma.project.findFirst.mockResolvedValue(null)
    const res = makeRes()
    const next = jest.fn()
    await projectWhatsappScope('projectId')({ workspace: { id: 1 }, params: { projectId: '7' } }, res, next)
    expect(prisma.project.findFirst.mock.calls[0][0].where).toEqual({ id: 7, workspaceId: 1 })
    expect(res.status).toHaveBeenCalledWith(404)
    expect(next).not.toHaveBeenCalled()
  })
})

describe('assertConversation', () => {
  it('busca la conversación dentro del ámbito de la ruta: la de otro cliente es 404', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue(null)
    const req = { params: { id: '3' }, workspace: { id: 1 }, waScope: { projectId: 7 } }
    await expect(assertConversation(req)).rejects.toMatchObject({ status: 404 })
    expect(prisma.whatsappConversation.findFirst.mock.calls[0][0].where).toEqual({ id: 3, workspaceId: 1, account: { projectId: 7 } })
  })
})

describe('webhook: de qué cuenta es el evento', () => {
  let event
  const verifyWebhookSignature = jest.fn()
  const req = (sig = 'abc') => ({ body: Buffer.from('{}'), headers: { 'x-chakra-signature-256': sig } })
  const inbound = (over = {}) => ({ kind: 'message', wabaId: 'waba1', phoneNumberId: 'pn-2', waMessageId: 'wamid.1', from: '5491100000000', type: 'text', text: 'Hola', ...over })

  beforeEach(() => {
    getProvider.mockReturnValue({ parseInboundEvent: () => event, verifyWebhookSignature })
    verifyWebhookSignature.mockReturnValue(true)
    prisma.whatsappMessage.findUnique.mockResolvedValue(null)
    prisma.whatsappConversation.findUnique.mockResolvedValue(null)
    prisma.whatsappConversation.upsert.mockResolvedValue({ id: 30, isBlocked: false, phoneE164: '+5491100000000' })
    prisma.whatsappMessage.create.mockResolvedValue({ id: 99 })
  })

  it('resuelve por phone_number_id: el mensaje de un proyecto queda en su número, sin CRM, y avisa a su ámbito', async () => {
    const projectAccount = { id: 2, workspaceId: 1, projectId: 7, webhookSecret: 's2' }
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([projectAccount])
    event = inbound()

    await handleChakraWebhook(req(), makeRes())

    expect(prisma.whatsappAccount.findMany.mock.calls[0][0].where).toEqual({ phoneNumberId: 'pn-2', status: { not: 'disconnected' } })
    expect(prisma.whatsappConversation.upsert.mock.calls[0][0].where).toEqual({ accountId_phoneE164: { accountId: 2, phoneE164: '+5491100000000' } })
    expect(prisma.contact.findFirst).not.toHaveBeenCalled()
    expect(emitTo).toHaveBeenCalledWith('workspace:1', 'whatsapp:message', { conversationId: 30, projectId: 7, messageId: 99 })
    expect(notifyWhatsappConversation.mock.calls[0][0]).toMatchObject({ projectId: 7, lead: null })
  })

  it('sin phone_number_id cae al WABA; si el WABA tiene dos números conectados, no adivina', async () => {
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([
      { id: 1, workspaceId: 1, projectId: null, webhookSecret: 's' },
      { id: 2, workspaceId: 1, projectId: 7, webhookSecret: 's' },
    ])
    event = inbound({ phoneNumberId: null })

    await handleChakraWebhook(req(), makeRes())

    expect(prisma.whatsappAccount.findMany.mock.calls[0][0].where).toEqual({ wabaId: 'waba1', status: { not: 'disconnected' } })
    expect(prisma.whatsappMessage.create).not.toHaveBeenCalled()
  })

  it('un phone_number_id que no matchea (cargado mal al conectar) también cae al WABA', async () => {
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, workspaceId: 1, projectId: null, webhookSecret: 's' }])
    event = inbound()
    await handleChakraWebhook(req(), makeRes())
    expect(prisma.whatsappAccount.findMany).toHaveBeenCalledTimes(2)
    expect(prisma.whatsappMessage.create).toHaveBeenCalled()
  })

  it('firma inválida con secret: 401 y marca la cuenta', async () => {
    const acc = { id: 1, workspaceId: 1, projectId: null, webhookSecret: 's' }
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([acc])
    verifyWebhookSignature.mockReturnValue(false)
    event = inbound()
    const res = makeRes()
    await handleChakraWebhook(req(), res)
    expect(res.status).toHaveBeenCalledWith(401)
    expect(markBadSignature).toHaveBeenCalledWith(acc)
  })

  it('si una candidata verificó con su secret, no se usa la vieja sin secret', async () => {
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([
      { id: 1, workspaceId: 1, projectId: null, webhookSecret: null },
      { id: 2, workspaceId: 1, projectId: 7, webhookSecret: 's2' },
    ])
    event = inbound({ phoneNumberId: null })
    await handleChakraWebhook(req(), makeRes())
    expect(prisma.whatsappConversation.upsert.mock.calls[0][0].where.accountId_phoneE164.accountId).toBe(2)
  })

  it('un aviso de la cuenta (account_update) se aplica a todos los números del WABA', async () => {
    prisma.whatsappAccount.findMany.mockResolvedValueOnce([
      { id: 1, workspaceId: 1, webhookSecret: 's' }, { id: 2, workspaceId: 1, webhookSecret: 's' },
    ])
    event = { kind: 'account_update', wabaId: 'waba1', event: 'PARTNER_REMOVED' }
    await handleChakraWebhook(req(), makeRes())
    expect(handleAccountUpdate).toHaveBeenCalledTimes(2)
  })
})

describe('account.controller', () => {
  const req = (body = {}, waScope = { workspaceId: 1, projectId: null, account: null }) => ({
    body, waScope, workspace: { id: 1, slug: 'bliss' }, user: { userId: 5 },
  })
  const BODY = { phoneNumberId: 'pn-9', pluginId: 'pl', accessToken: 'tok', webhookSecret: 'sec', wabaId: 'waba1' }

  beforeEach(() => {
    prisma.whatsappAccount.findUnique.mockResolvedValue(null)
    prisma.whatsappAccount.findFirst.mockResolvedValue(null)
    prisma.whatsappAccount.create.mockImplementation(({ data }) => Promise.resolve({ id: 10, ...data }))
    prisma.whatsappAccount.update.mockImplementation(({ data }) => Promise.resolve({ id: 10, ...data }))
  })

  it('conecta un número nuevo en el ámbito, con el secret cifrado', async () => {
    const res = makeRes()
    await account.connectAccount(req(BODY, { workspaceId: 1, projectId: 7, account: null }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(201)
    expect(prisma.whatsappAccount.create.mock.calls[0][0].data).toMatchObject({ workspaceId: 1, projectId: 7, webhookSecret: 'enc:sec' })
  })

  it('sin Webhook Secret no conecta un número nuevo', async () => {
    const res = makeRes()
    await account.connectAccount(req({ ...BODY, webhookSecret: '' }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json.mock.calls[0][0].code).toBe('WHATSAPP_WEBHOOK_SECRET_REQUIRED')
    expect(prisma.whatsappAccount.create).not.toHaveBeenCalled()
  })

  it('con otro número activo en el ámbito: 409', async () => {
    const res = makeRes()
    await account.connectAccount(req(BODY, { workspaceId: 1, projectId: null, account: { id: 3 } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe('WHATSAPP_ALREADY_CONNECTED')
  })

  it('un número que es de otro ámbito del workspace: 409', async () => {
    prisma.whatsappAccount.findUnique.mockResolvedValue({ id: 4, projectId: null, status: 'active' })
    const res = makeRes()
    await account.connectAccount(req(BODY, { workspaceId: 1, projectId: 7, account: null }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe('WHATSAPP_NUMBER_IN_OTHER_SCOPE')
  })

  it('el mismo número activo en otro workspace: 409', async () => {
    prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 50 })
    const res = makeRes()
    await account.connectAccount(req(BODY), res, jest.fn())
    expect(prisma.whatsappAccount.findFirst.mock.calls[0][0].where).toEqual({ phoneNumberId: 'pn-9', status: { not: 'disconnected' } })
    expect(res.status).toHaveBeenCalledWith(409)
  })

  it('reconectar el mismo número reusa su fila (y sus conversaciones) aunque no se reenvíe el secret', async () => {
    prisma.whatsappAccount.findUnique.mockResolvedValue({ id: 4, projectId: null, status: 'disconnected', webhookSecret: 'enc:viejo' })
    const res = makeRes()
    await account.connectAccount(req({ ...BODY, accessToken: '', webhookSecret: '' }), res, jest.fn())
    expect(prisma.whatsappAccount.update.mock.calls[0][0]).toMatchObject({ where: { id: 4 }, data: { status: 'active' } })
    expect(prisma.whatsappAccount.create).not.toHaveBeenCalled()
  })

  it('desconectar no borra: marca la cuenta y cancela las respuestas agendadas del bot', async () => {
    const res = makeRes()
    await account.disconnectAccount(req({}, { workspaceId: 1, projectId: null, account: { id: 3 } }), res, jest.fn())
    expect(prisma.whatsappAccount.update).toHaveBeenCalledWith({ where: { id: 3 }, data: { status: 'disconnected' } })
    expect(prisma.whatsappConversation.updateMany).toHaveBeenCalledWith({ where: { accountId: 3, botReplyDueAt: { not: null } }, data: { botReplyDueAt: null } })
    expect(res.json).toHaveBeenCalledWith({ ok: true })
  })
})
