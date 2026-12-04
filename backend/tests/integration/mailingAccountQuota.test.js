// Mailing: plan de la cuenta de Resend. Al verificar se guardan los límites del
// plan junto a la credencial (el tope diario del gratuito recorta el envío) y se
// avisa si el tope configurado lo supera; GET /config/usage da el consumo en vivo.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  projectMember:   { findUnique: jest.fn() },
  project:         { findFirst: jest.fn(), findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
  mailingConfig:   { findUnique: jest.fn(), update: jest.fn() },
}))
jest.mock('../../src/services/mailing/providers', () => {
  const provider = { verify: jest.fn(), usage: jest.fn(), sendBatch: jest.fn(), supportsWebhooks: true, PER_TICK: 100 }
  return { getProvider: () => provider, PROVIDER_KEYS: ['resend', 'smtp', 'ses'], __provider: provider }
})

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const { encrypt } = require('../../src/lib/encryption')
const { readCredentials } = require('../../src/services/mailing/config')
const { __provider: provider } = require('../../src/services/mailing/providers')
const app = require('../../src/app')

const FREE_USAGE = {
  plan: 'free',
  daily: { limit: 100, used: 4, resetsAt: '2026-12-05T00:00:00.000Z' },
  monthly: { limit: 3000, used: 1240, resetsAt: '2027-01-01T00:00:00.000Z' },
}
const config = (over = {}) => ({
  id: 1, projectId: 7, workspaceId: 1, provider: 'resend', status: 'unverified', fromEmail: 'hola@cliente.com',
  dailyLimit: 500, webhookToken: 'tok', webhookId: 'wh_1', webhookSecret: null,
  credentials: encrypt(JSON.stringify({ apiKey: 're_test_123456789' })), ...over,
})

function asAdmin(req) {
  const token = jwt.sign({ userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'A', email: 'a@t.com' }, process.env.JWT_SECRET)
  return req.set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
}

beforeEach(() => {
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'bliss', status: 'active', name: 'B', disabledFeatureKeys: '[]', members: [{ workspaceId: 1, userId: 1, role: 'admin', active: true }] })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'admin', active: true })
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({ key: where.key, enabledGlobally: true, enabledWorkspaceIds: '[]' }))
  prisma.project.findFirst.mockResolvedValue({ id: 7 })
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false, marketingEnabled: true, contenidoEnabled: true })
  prisma.mailingConfig.update.mockImplementation(({ data }) => Promise.resolve({ ...config(), ...data }))
})

describe('POST /config/verify con Resend', () => {
  it('guarda los límites del plan junto a la credencial y avisa si el tope configurado supera el del plan gratuito', async () => {
    prisma.mailingConfig.findUnique.mockResolvedValue(config())
    provider.verify.mockResolvedValue({
      warnings: [], info: { usage: FREE_USAGE, accountQuota: { plan: 'free', daily: 100, monthly: 3000, checkedAt: '2026-12-04T12:00:00.000Z' } },
    })

    const res = await asAdmin(request(app).post('/api/marketing/projects/7/mailing/config/verify'))

    expect(res.status).toBe(200)
    const saved = prisma.mailingConfig.update.mock.calls[0][0].data
    expect(readCredentials(saved)).toEqual({
      apiKey: 're_test_123456789', accountQuota: { plan: 'free', daily: 100, monthly: 3000, checkedAt: '2026-12-04T12:00:00.000Z' },
    })
    expect(res.body.warnings.join(' ')).toMatch(/plan gratuito.*100 mails por día/)
    // La forma pública muestra el plan pero nunca la key.
    expect(res.body.config.accountQuota).toMatchObject({ plan: 'free', daily: 100 })
    expect(JSON.stringify(res.body)).not.toMatch(/re_test_123456789/)
  })

  it('si no se pudo leer el plan, borra los límites viejos (pudo cambiar de plan)', async () => {
    prisma.mailingConfig.findUnique.mockResolvedValue(config({
      credentials: encrypt(JSON.stringify({ apiKey: 're_test_123456789', accountQuota: { plan: 'free', daily: 100, monthly: 3000 } })),
    }))
    provider.verify.mockResolvedValue({ warnings: ['No pudimos leer el plan'], info: {} })

    const res = await asAdmin(request(app).post('/api/marketing/projects/7/mailing/config/verify'))

    expect(res.status).toBe(200)
    expect(readCredentials(prisma.mailingConfig.update.mock.calls[0][0].data)).toEqual({ apiKey: 're_test_123456789' })
  })
})

describe('GET /config/usage', () => {
  it('devuelve el consumo en vivo del proveedor', async () => {
    prisma.mailingConfig.findUnique.mockResolvedValue(config())
    provider.usage.mockResolvedValue({ ok: true, usage: FREE_USAGE })
    const res = await asAdmin(request(app).get('/api/marketing/projects/7/mailing/config/usage'))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ supported: true, ok: true, usage: FREE_USAGE })
    expect(provider.usage).toHaveBeenCalledWith({ apiKey: 're_test_123456789' })
  })

  it('sin credenciales cargadas no consulta al proveedor', async () => {
    prisma.mailingConfig.findUnique.mockResolvedValue(config({ credentials: null }))
    const res = await asAdmin(request(app).get('/api/marketing/projects/7/mailing/config/usage'))
    expect(res.body).toEqual({ supported: false })
    expect(provider.usage).not.toHaveBeenCalled()
  })
})
