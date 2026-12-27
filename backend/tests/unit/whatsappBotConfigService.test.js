// services/whatsappBotConfig.service.js y middleware/portalWhatsapp.js (Fase 6
// de "WhatsApp por proyecto"):
//  - changedFields: qué cuenta como cambio (tope en Decimal vs número, modelo
//    por defecto, listas).
//  - saveBotConfig registra quién cambió qué: persona, agente o contacto del
//    portal; si no cambió nada, no registra.
//  - portalWhatsappAccess: qué ve un contacto según el portal, las llaves y sus permisos.
jest.mock('../../src/lib/prisma', () => ({
  whatsappBotConfig: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  whatsappBotConfigEvent: { create: jest.fn() },
  featureFlag: { findUnique: jest.fn() },
  workspace: { findUnique: jest.fn() },
  project: { findFirst: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const { changedFields, saveBotConfig, DEFAULT_CONFIG } = require('../../src/services/whatsappBotConfig.service')
const { portalWhatsappAccess } = require('../../src/middleware/portalWhatsapp')

const SAVED = { ...DEFAULT_CONFIG, id: 1, prompt: 'Hola', monthlyCostCapUsd: '15', model: 'haiku-5-5' }

beforeEach(() => {
  jest.clearAllMocks()
  prisma.whatsappBotConfig.findFirst.mockResolvedValue(SAVED)
  prisma.whatsappBotConfig.update.mockImplementation(({ data }) => Promise.resolve({ ...SAVED, ...data }))
  prisma.whatsappBotConfigEvent.create.mockResolvedValue({})
})

describe('changedFields', () => {
  it('un tope guardado como Decimal no cuenta como cambio si es el mismo número', () => {
    expect(changedFields(SAVED, { monthlyCostCapUsd: 15 })).toEqual([])
    expect(changedFields(SAVED, { monthlyCostCapUsd: 20 })).toEqual(['monthlyCostCapUsd'])
  })

  it('sin config guardada compara contra los valores por defecto', () => {
    expect(changedFields(null, { enabled: false, prompt: DEFAULT_CONFIG.prompt })).toEqual([])
    expect(changedFields(null, { enabled: true })).toEqual(['enabled'])
  })

  it('las listas se comparan por contenido', () => {
    expect(changedFields({ ...SAVED, blockedWords: ['a'] }, { blockedWords: ['a'] })).toEqual([])
    expect(changedFields({ ...SAVED, blockedWords: ['a'] }, { blockedWords: ['a', 'b'] })).toEqual(['blockedWords'])
  })
})

describe('saveBotConfig registra quién cambió qué', () => {
  const body = { ...SAVED, monthlyCostCapUsd: 15, prompt: 'Nuevo' }

  it('una persona', async () => {
    const { fields } = await saveBotConfig({ workspaceId: 1, projectId: 10, body, actor: { type: 'user', userId: 4 } })
    expect(fields).toEqual(['prompt'])
    expect(prisma.whatsappBotConfigEvent.create.mock.calls[0][0].data).toEqual({
      workspaceId: 1, projectId: 10, kind: 'config', fields: ['prompt'], actorType: 'user', userId: 4, agentId: null, agentName: null,
    })
  })

  it('un agente, con su dueño', async () => {
    await saveBotConfig({ workspaceId: 1, projectId: null, body, actor: { type: 'agent', userId: 4, agentId: 9, agentName: 'Grok' } })
    expect(prisma.whatsappBotConfigEvent.create.mock.calls[0][0].data).toMatchObject({ actorType: 'agent', userId: 4, agentId: 9, agentName: 'Grok', projectId: null })
  })

  it('un contacto del portal, con su nombre', async () => {
    await saveBotConfig({ workspaceId: 1, projectId: 10, body, actor: { type: 'portal', contact: { id: 7, name: null, email: 'ana@sol.com' } } })
    expect(prisma.whatsappBotConfigEvent.create.mock.calls[0][0].data).toMatchObject({ actorType: 'portal', portalContactId: 7, actorLabel: 'ana@sol.com' })
  })

  it('sin cambios no registra', async () => {
    await saveBotConfig({ workspaceId: 1, projectId: 10, body: { ...SAVED, monthlyCostCapUsd: 15 }, actor: { type: 'user', userId: 4 } })
    expect(prisma.whatsappBotConfigEvent.create).not.toHaveBeenCalled()
  })

  it('si el registro falla, el guardado sigue', async () => {
    prisma.whatsappBotConfigEvent.create.mockRejectedValue(new Error('db'))
    const { config } = await saveBotConfig({ workspaceId: 1, projectId: 10, body, actor: { type: 'user', userId: 4 } })
    expect(config.prompt).toBe('Nuevo')
  })
})

describe('portalWhatsappAccess', () => {
  const portal = { workspaceId: 1, projectId: 10, whatsappEnabled: true }
  function keys({ flag = true, section = true } = {}) {
    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'whatsapp_proyectos', enabledGlobally: flag, enabledWorkspaceIds: '[]' })
    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '[]' })
    prisma.project.findFirst.mockResolvedValue({ whatsappEnabled: section })
  }

  it('con todo prendido, los permisos del contacto', async () => {
    keys()
    expect(await portalWhatsappAccess(portal, { whatsappInbox: true, whatsappBot: false })).toEqual({ canInbox: true, canBot: false })
  })

  it('un contacto sin ningún permiso no ve la sección', async () => {
    keys()
    expect(await portalWhatsappAccess(portal, { whatsappInbox: false, whatsappBot: false })).toBeNull()
  })

  it('sin contacto, con el portal apagado o sin las llaves: null', async () => {
    keys()
    expect(await portalWhatsappAccess(portal, null)).toBeNull()
    expect(await portalWhatsappAccess({ ...portal, whatsappEnabled: false }, { whatsappInbox: true })).toBeNull()
    keys({ section: false })
    expect(await portalWhatsappAccess(portal, { whatsappInbox: true })).toBeNull()
    keys({ flag: false })
    expect(await portalWhatsappAccess(portal, { whatsappInbox: true })).toBeNull()
  })
})
