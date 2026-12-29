// WhatsApp del proyecto en el portal del cliente (Fase 6 de "WhatsApp por
// proyecto"): /api/public/client-portal/:slug/whatsapp/*.
//  - Las llaves, en orden: la sección del portal, el flag + la sección del
//    proyecto, un contacto identificado y su permiso (bandeja o bot).
//  - La bandeja es solo la del número del proyecto: un chat de otro ámbito es 404.
//  - Responder firma como el contacto (senderType 'client') y cuenta como
//    intervención humana (el bot se retira con stopOnHumanReply).
//  - El bot: el cliente no cambia el modelo, el tope ni si está prendido; cada
//    cambio queda registrado y avisa en el chat del proyecto.
//  - El playground tiene tope de pruebas por día.
jest.mock('../../src/lib/chatChannels', () => ({ ensureProjectChannel: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/lib/chatSystemMessage', () => ({
  SYSTEM_TYPES: { WHATSAPP_BOT_EDITED: 'whatsapp_bot_edited' },
  postProjectSystemMessage: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../../src/lib/whatsappRead', () => ({
  markConversationRead: jest.fn(), isConversationUnread: jest.fn(), lastUnreadableMessageIds: jest.fn().mockResolvedValue(new Map()),
}))
jest.mock('../../src/lib/whatsappProvider', () => ({
  getProvider: jest.fn(() => ({ sendSessionMessage: jest.fn().mockResolvedValue({ waMessageId: 'wamid.1' }) })),
  decryptAccount: jest.fn(a => a),
}))
jest.mock('../../src/services/whatsappBotRules.service', () => ({
  ...jest.requireActual('../../src/services/whatsappBotRules.service'),
  stopBotOnHumanReply: jest.fn().mockResolvedValue(undefined),
  workspaceTimezone: jest.fn().mockResolvedValue('America/Argentina/Buenos_Aires'),
}))
jest.mock('../../src/services/whatsappBot.service', () => ({
  ...jest.requireActual('../../src/services/whatsappBot.service'),
  generateBotReply: jest.fn(),
}))
jest.mock('../../src/services/whatsappBotDocument.service', () => ({
  uploadDocument: jest.fn(), listDocuments: jest.fn().mockResolvedValue([]), deleteDocument: jest.fn(),
}))

jest.mock('../../src/lib/prisma', () => ({
  projectClientPortal:    { findUnique: jest.fn() },
  clientPortalContact:    { findUnique: jest.fn() },
  featureFlag:            { findUnique: jest.fn() },
  workspace:              { findUnique: jest.fn() },
  project:                { findFirst: jest.fn() },
  whatsappAccount:        { findFirst: jest.fn(), findUnique: jest.fn() },
  whatsappConversation:   { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  whatsappMessage:        { findMany: jest.fn(), create: jest.fn() },
  whatsappBotConfig:      { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  whatsappBotConfigEvent: { create: jest.fn(), count: jest.fn() },
  aiTokenLog:             { groupBy: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { stopBotOnHumanReply } = require('../../src/services/whatsappBotRules.service')
const { generateBotReply } = require('../../src/services/whatsappBot.service')
const { postProjectSystemMessage } = require('../../src/lib/chatSystemMessage')
const app     = require('../../src/app')

const SLUG = 'panaderia'
const BASE = `/api/public/client-portal/${SLUG}/whatsapp`
const PORTAL = { id: 3, slug: SLUG, active: true, workspaceId: 1, projectId: 10, whatsappEnabled: true }
const CONTACT = { id: 7, portalId: 3, active: true, email: 'ana@sol.com', name: 'Ana', whatsappInbox: true, whatsappBot: true }

function token({ contactId = CONTACT.id } = {}) {
  return jwt.sign({ purpose: 'client-portal-live', portalId: PORTAL.id, projectId: 10, workspaceId: 1, ...(contactId ? { contactId } : {}) }, process.env.JWT_SECRET)
}

function setup({ portal = {}, contact = {}, flag = true, projectSection = true } = {}) {
  prisma.projectClientPortal.findUnique.mockResolvedValue({ ...PORTAL, ...portal })
  prisma.clientPortalContact.findUnique.mockResolvedValue({ ...CONTACT, ...contact })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'whatsapp_proyectos', enabledGlobally: flag, enabledWorkspaceIds: '[]' })
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, disabledFeatureKeys: '[]', timezone: 'America/Argentina/Buenos_Aires' })
  prisma.project.findFirst.mockResolvedValue({ whatsappEnabled: projectSection })
}

const call = (method, path, opts) =>
  request(app)[method](`${BASE}${path}`).set('Authorization', `Bearer ${token(opts)}`)

const OPEN = { id: 50, workspaceId: 1, accountId: 5, phoneE164: '+5491100000000', contactName: 'Juan', botEnabled: true, lastInboundAt: new Date(), contactId: null, isBlocked: false }
const SAVED_BOT = {
  id: 1, workspaceId: 1, projectId: 10, enabled: true, onlyNewConversations: false, agentWaitMins: 0, prompt: 'Sos la panadería',
  blockedWords: [], escalationWords: [], examples: [], handoffMessage: null, model: 'haiku-5-5',
  scheduleMode: 'always', schedule: [], outOfHoursMessage: null, stopOnHumanReply: true, monthlyCostCapUsd: '15',
}

beforeEach(() => {
  jest.clearAllMocks()
  setup()
  prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 5, projectId: 10, status: 'active', displayPhoneNumber: '+54 9 11 0000-0000' })
  prisma.whatsappAccount.findUnique.mockResolvedValue({ id: 5, projectId: 10, status: 'active', provider: 'chakra', pluginId: 'p' })
  prisma.whatsappConversation.findMany.mockResolvedValue([])
  prisma.whatsappConversation.findFirst.mockResolvedValue(OPEN)
  prisma.whatsappConversation.update.mockImplementation(({ data }) => Promise.resolve({ ...OPEN, ...data, agentControl: null }))
  prisma.whatsappMessage.findMany.mockResolvedValue([])
  prisma.whatsappMessage.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, createdAt: new Date(), ...data }))
  prisma.whatsappBotConfig.findFirst.mockResolvedValue(SAVED_BOT)
  prisma.whatsappBotConfig.update.mockImplementation(({ data }) => Promise.resolve({ ...SAVED_BOT, ...data }))
  prisma.whatsappBotConfigEvent.count.mockResolvedValue(0)
  prisma.whatsappBotConfigEvent.create.mockResolvedValue({})
  // Gasto del mes contra el tope del bot (USD 15): sin consumo todavía.
  prisma.aiTokenLog.groupBy.mockResolvedValue([])
})

describe('las llaves', () => {
  it('con la sección del portal apagada: 404 WHATSAPP_NOT_ENABLED', async () => {
    setup({ portal: { whatsappEnabled: false } })
    const res = await call('get', '/conversations')
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('WHATSAPP_NOT_ENABLED')
  })

  it('sin el flag del workspace o con la sección del proyecto apagada: 404', async () => {
    setup({ flag: false })
    expect((await call('get', '/conversations')).status).toBe(404)
    setup({ projectSection: false })
    expect((await call('get', '/conversations')).status).toBe(404)
  })

  it('un token viejo sin contacto: 403 CONTACT_REQUIRED', async () => {
    const res = await call('get', '/conversations', { contactId: null })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CONTACT_REQUIRED')
  })

  it('sin permiso de bandeja no lista; sin permiso de bot no entrena', async () => {
    setup({ contact: { whatsappInbox: false } })
    expect((await call('get', '/conversations')).body.code).toBe('WHATSAPP_PERMISSION')
    expect((await call('get', '/bot')).status).toBe(200)
    setup({ contact: { whatsappBot: false } })
    expect((await call('get', '/bot')).body.code).toBe('WHATSAPP_PERMISSION')
  })

  it('el resumen dice qué puede hacer', async () => {
    setup({ contact: { whatsappBot: false } })
    const res = await call('get', '')
    expect(res.body).toMatchObject({ canInbox: true, canBot: false, account: { displayPhoneNumber: '+54 9 11 0000-0000' } })
  })
})

describe('bandeja', () => {
  it('lista solo las del número del proyecto', async () => {
    await call('get', '/conversations')
    expect(prisma.whatsappConversation.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: 1, account: { projectId: 10 }, isBlocked: false })
  })

  it('un chat de otro ámbito no se lee: 404', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue(null)
    const res = await call('get', '/conversations/99/messages')
    expect(res.status).toBe(404)
    expect(prisma.whatsappConversation.findFirst.mock.calls[0][0].where).toMatchObject({ id: 99, workspaceId: 1, account: { projectId: 10 } })
  })

  it('los mensajes no exponen ids internos y los adjuntos van por la URL pública', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{
      id: 1, direction: 'out', content: 'Hola', createdAt: new Date(), status: 'sent', senderType: 'user', senderAgentId: 4,
      senderUser: { name: 'Pedro' }, senderPortalContact: null, media: { id: 'abc', kind: 'image', mimeType: 'image/png', fileName: 'a.png' },
    }])
    const res = await call('get', '/conversations/50/messages')
    const m = res.body.messages[0]
    expect(m.sender).toBe('Agencia')
    expect(m).not.toHaveProperty('senderAgentId')
    expect(m.media.url).toBe('/api/public/whatsapp-media/abc')
  })

  it('responder firma como el contacto y cuenta como intervención humana', async () => {
    const res = await call('post', '/conversations/50/messages').send({ content: 'Sí, tenemos' })
    expect(res.status).toBe(201)
    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).toMatchObject({
      senderType: 'client', senderPortalContactId: 7, direction: 'out', content: 'Sí, tenemos',
    })
    expect(prisma.whatsappMessage.create.mock.calls[0][0].data).not.toHaveProperty('senderUserId')
    expect(stopBotOnHumanReply).toHaveBeenCalledWith(expect.objectContaining({ projectId: 10, conversationId: 50, reason: 'human_reply' }))
    expect(res.body.sender).toBe('Ana')
  })

  it('con la ventana vencida: 400 SESSION_WINDOW_EXPIRED', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue({ ...OPEN, lastInboundAt: new Date(Date.now() - 25 * 3600 * 1000) })
    const res = await call('post', '/conversations/50/messages').send({ content: 'Hola' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('SESSION_WINDOW_EXPIRED')
  })

  it('devolverla al bot con una nota', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue({ ...OPEN, botEnabled: false })
    const res = await call('patch', '/conversations/50/bot').send({ botEnabled: true, note: 'Ya le pasé el precio' })
    expect(res.status).toBe(200)
    expect(prisma.whatsappConversation.update.mock.calls[0][0].data).toMatchObject({ botEnabled: true, botNote: 'Ya le pasé el precio', agentControlId: null })
  })
})

describe('bot', () => {
  it('no deja cambiar el modelo, el tope ni prenderlo o pausarlo; sí lo editable', async () => {
    const res = await call('put', '/bot').send({ prompt: 'Somos una panadería de barrio', enabled: false, model: 'opus-5-6', monthlyCostCapUsd: 999 })
    expect(res.status).toBe(200)
    const data = prisma.whatsappBotConfig.update.mock.calls[0][0].data
    expect(data.prompt).toBe('Somos una panadería de barrio')
    expect(data.enabled).toBe(true)
    expect(data.model).toBe('haiku-5-5')
    expect(data.monthlyCostCapUsd).toBe(15)
    expect(data.stopOnHumanReply).toBe(true)
  })

  it('el cambio queda registrado a nombre del contacto y avisa en el chat del proyecto', async () => {
    await call('put', '/bot').send({ prompt: 'Nuevo', escalationWords: ['reclamo'] })
    expect(prisma.whatsappBotConfigEvent.create.mock.calls[0][0].data).toMatchObject({
      workspaceId: 1, projectId: 10, kind: 'config', actorType: 'portal', portalContactId: 7, fields: ['prompt', 'escalationWords'],
    })
    await new Promise(r => setImmediate(r))
    expect(postProjectSystemMessage).toHaveBeenCalledWith(10, 1, 'whatsapp_bot_edited', expect.stringContaining('Ana (cliente) cambió la personalidad y las palabras de derivación'))
  })

  it('guardar sin cambios no registra ni avisa', async () => {
    await call('put', '/bot').send({ prompt: 'Sos la panadería' })
    expect(prisma.whatsappBotConfigEvent.create).not.toHaveBeenCalled()
    await new Promise(r => setImmediate(r))
    expect(postProjectSystemMessage).not.toHaveBeenCalled()
  })

  it('la prueba usa el modelo guardado y queda registrada', async () => {
    generateBotReply.mockResolvedValue({ replyText: 'Abrimos de 8 a 20', escalate: false })
    const res = await call('post', '/bot/test').send({ messages: [{ role: 'cliente', text: '¿A qué hora abren?' }], config: { prompt: 'Probando', model: 'opus-5-6' } })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ replyText: 'Abrimos de 8 a 20', escalate: false, reason: null })
    const arg = generateBotReply.mock.calls[0][0]
    expect(arg.config).toMatchObject({ prompt: 'Probando', model: 'haiku-5-5' })
    expect(prisma.whatsappBotConfigEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'test', actorType: 'portal', portalContactId: 7 })
  })

  it('con el tope de pruebas del día: 429 y no gasta IA', async () => {
    prisma.whatsappBotConfigEvent.count.mockResolvedValueOnce(20).mockResolvedValueOnce(20)
    const res = await call('post', '/bot/test').send({ messages: [{ role: 'cliente', text: 'hola' }] })
    expect(res.status).toBe(429)
    expect(res.body.code).toBe('PORTAL_TEST_LIMIT')
    expect(generateBotReply).not.toHaveBeenCalled()
  })

  it('lo que ve: editable + lo de la agencia en lectura, sin el costo', async () => {
    const res = await call('get', '/bot')
    expect(res.body).toMatchObject({ prompt: 'Sos la panadería', enabled: true, modelName: 'Claude Haiku 5.5' })
    expect(res.body).not.toHaveProperty('agentWaitMins')
    expect(res.body).not.toHaveProperty('monthlyCostCapUsd')
  })

  it('el gasto del bot no se expone en el portal', async () => {
    const res = await call('get', '/bot/usage')
    expect(res.status).toBe(404)
  })

  it('con el tope de gasto alcanzado, la prueba avisa sin montos', async () => {
    const rules = require('../../src/services/whatsappBotRules.service')
    const spy = jest.spyOn(rules, 'capStatus').mockResolvedValue({ reached: true, capUsd: 15 })
    try {
      const res = await call('post', '/bot/test').send({ messages: [{ role: 'cliente', text: 'hola' }] })
      expect(res.status).toBe(429)
      expect(res.body.code).toBe('BOT_COST_CAP_REACHED')
      expect(res.body.error).not.toMatch(/USD|\d/)
      expect(res.body.error).toMatch(/agencia/)
      expect(generateBotReply).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
  })
})
