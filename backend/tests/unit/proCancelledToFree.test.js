/**
 * Decisión del dueño (dic 2026): al cancelar Pro el workspace pasa a las reglas del plan
 * Gratis, sin bloquear la lectura (lo que promete la página de precios). Antes quedaba
 * 'cancelled' y el middleware respondía 402 hasta en los GET.
 * - Hasta el límite gratis de usuarios activos → 'active' (plan Gratis).
 * - Por encima → 'past_due': se lee pero no se escribe hasta desactivar gente o pagar.
 * Un 'cancelled' sin suscripción terminada es una cancelación manual del staff y no se toca.
 */
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
jest.mock('../../src/lib/stripe', () => ({
  webhooks:      { constructEvent: jest.fn() },
  subscriptions: { retrieve: jest.fn(), list: jest.fn() },
  invoices:      { retrieve: jest.fn() },
  checkout:      { sessions: { retrieve: jest.fn() } },
}))
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { update: jest.fn().mockResolvedValue({}), findUnique: jest.fn() },
  subscription:    { findUnique: jest.fn(), upsert: jest.fn((a) => a), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  workspaceMember: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
  $transaction:    jest.fn(async (ops) => ops),
  stripeEvent:     { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}), deleteMany: jest.fn() },
}))
jest.mock('../../src/services/email.service', () => ({
  sendPaymentSuccessEmail:  jest.fn().mockResolvedValue(),
  sendPaymentFailedEmail:   jest.fn().mockResolvedValue(),
  sendPlatformNotification: jest.fn(),
  platformCard:             jest.fn(() => ''),
  escHtml:                  jest.fn((s) => s),
}))
jest.mock('../../src/lib/platformSettings', () => ({ getSetting: jest.fn().mockResolvedValue(3) }))

const stripe = require('../../src/lib/stripe')
const prisma = require('../../src/lib/prisma')
const { handleWebhook } = require('../../src/webhooks/stripe.webhook')
const { reconcileWorkspaceTier } = require('../../src/services/billingTier.service')
const { syncFromStripe, getStatus } = require('../../src/controllers/billing.controller')

const WS = { id: 10, name: 'Acme', status: 'active', trialEndsAt: null, billingExempt: false }
const SUB = (status) => ({ id: 'sub_1', object: 'subscription', status, metadata: { workspaceId: '10' }, items: { data: [{ quantity: 4 }] } })

async function deliver(type, status) {
  stripe.subscriptions.retrieve.mockResolvedValue(SUB(status))
  stripe.webhooks.constructEvent.mockReturnValue({ id: `evt_${type}`, type, data: { object: { id: 'sub_1', object: 'subscription' } } })
  const res = { statusCode: 200 }
  res.status = jest.fn((c) => { res.statusCode = c; return res })
  res.json = jest.fn((b) => { res.body = b; return res })
  await handleWebhook({ headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}') }, res)
  return res
}
const statusWrites = () => prisma.workspace.update.mock.calls.map(c => c[0].data.status)

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  prisma.workspace.findUnique.mockResolvedValue(WS)
  // La fila ya marcada como terminada (el handler la actualiza antes de reconciliar).
  prisma.subscription.findUnique.mockResolvedValue({ stripeSubId: 'sub_1', status: 'cancelled' })
})
afterEach(() => jest.restoreAllMocks())

describe('subscription.deleted', () => {
  test('dentro del límite gratis: queda active (plan Gratis), nunca cancelled', async () => {
    prisma.workspaceMember.count.mockResolvedValue(3)
    prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'past_due' })
    const res = await deliver('customer.subscription.deleted', 'canceled')
    expect(res.statusCode).toBe(200)
    expect(statusWrites()).toEqual(['active'])
  })

  test('por encima del límite: past_due (lectura sí, escritura no)', async () => {
    prisma.workspaceMember.count.mockResolvedValue(8)
    await deliver('customer.subscription.deleted', 'canceled')
    expect(statusWrites()).toEqual(['past_due'])
  })
})

test('subscription.updated a canceled: misma regla, no escribe cancelled', async () => {
  prisma.workspaceMember.count.mockResolvedValue(2)
  prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'past_due' })
  await deliver('customer.subscription.updated', 'canceled')
  expect(statusWrites()).toEqual(['active'])
})

test('subscription.updated a past_due (sigue viva): el estado lo pone Stripe, como siempre', async () => {
  prisma.subscription.findUnique.mockResolvedValue({ stripeSubId: 'sub_1', status: 'past_due' })
  await deliver('customer.subscription.updated', 'past_due')
  expect(statusWrites()).toEqual(['past_due'])
  expect(prisma.workspaceMember.count).not.toHaveBeenCalled()
})

describe('reconcileWorkspaceTier con cancelled', () => {
  test('los cancelled que dejó el webhook viejo (suscripción terminada) pasan a Gratis', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'cancelled' })
    prisma.workspaceMember.count.mockResolvedValue(1)
    expect(await reconcileWorkspaceTier(10)).toBe('active')
  })

  test('cancelación manual (sin suscripción terminada): no se toca', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'cancelled' })
    prisma.subscription.findUnique.mockResolvedValue(null)
    expect(await reconcileWorkspaceTier(10)).toBeNull()
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  test('suscripción con pago atrasado (viva): Stripe manda, no se pasa a Gratis aunque entren', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'past_due' })
    prisma.subscription.findUnique.mockResolvedValue({ stripeSubId: 'sub_1', status: 'past_due' })
    prisma.workspaceMember.count.mockResolvedValue(1)
    expect(await reconcileWorkspaceTier(10)).toBeNull()
  })
})

test('sync al volver de Stripe con la suscripción cancelada: regla de Gratis', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [SUB('canceled')] })
  prisma.workspaceMember.count.mockResolvedValue(2)
  prisma.workspace.findUnique.mockResolvedValue({ ...WS, status: 'past_due' })
  const res = { json: jest.fn() }
  await syncFromStripe({ workspace: { ...WS, status: 'past_due', stripeCustomerId: 'cus_1' } }, res, (e) => { throw e })
  expect(statusWrites()).toEqual(['active'])
  expect(res.json).toHaveBeenCalledWith({ synced: true, status: 'active' })
})

test('GET /billing/status: con la suscripción terminada el plan es Gratis, no Pro', async () => {
  prisma.workspaceMember.count.mockResolvedValue(2)
  const res = { json: jest.fn() }
  await getStatus({ workspace: WS, workspaceMember: { role: 'owner' } }, res, (e) => { throw e })
  expect(res.json.mock.calls[0][0].plan).toBe('free')
})
