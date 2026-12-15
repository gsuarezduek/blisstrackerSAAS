/**
 * El webhook ubicaba el workspace solo por `metadata.workspaceId`, sin mirar si la
 * suscripción del evento era la vigente. Un `subscription.deleted` de una suscripción
 * vieja (o de una duplicada que se cancela) dejaba 'cancelled' a un workspace que paga
 * con otra. Ahora se compara con la guardada:
 * - la misma, o todavía no hay ninguna → se procesa;
 * - otra viva y la guardada terminó → se procesa y pasa a ser la vigente;
 * - otra que ya terminó → se ignora;
 * - otra viva con la guardada también viva → se ignora y se avisa (cobro doble).
 */
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
jest.mock('../../src/lib/stripe', () => ({
  webhooks:      { constructEvent: jest.fn() },
  subscriptions: { retrieve: jest.fn(), list: jest.fn() },
  invoices:      { retrieve: jest.fn() },
  checkout:      { sessions: { retrieve: jest.fn() } },
}))
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { update: jest.fn((a) => a), findUnique: jest.fn().mockResolvedValue({ name: 'Acme' }) },
  subscription:    { findUnique: jest.fn(), upsert: jest.fn((a) => a), updateMany: jest.fn((a) => a) },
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
jest.mock('../../src/lib/platformSettings', () => ({ getSetting: jest.fn() }))

const stripe = require('../../src/lib/stripe')
const prisma = require('../../src/lib/prisma')
const { sendPlatformNotification } = require('../../src/services/email.service')
const { handleWebhook } = require('../../src/webhooks/stripe.webhook')
const { syncFromStripe } = require('../../src/controllers/billing.controller')

const subObj = (id, status) => ({ id, object: 'subscription', status, metadata: { workspaceId: '10' }, items: { data: [{ quantity: 2 }] } })
// Lo que Stripe tiene hoy de cada suscripción.
let inStripe
async function deliver(type, object) {
  stripe.webhooks.constructEvent.mockReturnValue({ id: `evt_${type}`, type, data: { object } })
  const res = { statusCode: 200 }
  res.status = jest.fn((c) => { res.statusCode = c; return res })
  res.json = jest.fn((b) => { res.body = b; return res })
  await handleWebhook({ headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}') }, res)
  return res
}
const storedSub = (stripeSubId) => prisma.subscription.findUnique.mockResolvedValue(stripeSubId ? { stripeSubId } : null)

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  inStripe = { sub_old: subObj('sub_old', 'canceled'), sub_new: subObj('sub_new', 'active') }
  stripe.subscriptions.retrieve.mockImplementation(async (id) => {
    if (!inStripe[id]) throw Object.assign(new Error('No such subscription'), { code: 'resource_missing' })
    return inStripe[id]
  })
})
afterEach(() => jest.restoreAllMocks())

describe('subscription.deleted', () => {
  test('de una suscripción vieja: no cancela al workspace que paga con otra', async () => {
    storedSub('sub_new')
    const res = await deliver('customer.subscription.deleted', { id: 'sub_old', object: 'subscription' })
    expect(res.statusCode).toBe(200)
    expect(prisma.workspace.update).not.toHaveBeenCalled()
    expect(prisma.subscription.updateMany).not.toHaveBeenCalled()
    expect(sendPlatformNotification).not.toHaveBeenCalled()
  })

  test('de la vigente: se procesa (pasa a las reglas de Gratis) y avisa la baja', async () => {
    storedSub('sub_old')
    await deliver('customer.subscription.deleted', { id: 'sub_old', object: 'subscription' })
    expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { workspaceId: 10 }, data: { status: 'cancelled' } })
    expect(prisma.workspace.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'cancelled' } }))
    expect(sendPlatformNotification).toHaveBeenCalledWith('cancellation', expect.anything())
  })
})

describe('subscription.updated', () => {
  test('de una vieja que terminó: no toca nada', async () => {
    storedSub('sub_new')
    await deliver('customer.subscription.updated', { id: 'sub_old', object: 'subscription' })
    expect(prisma.subscription.upsert).not.toHaveBeenCalled()
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  test('de una nueva que reemplaza a una que terminó: pasa a ser la vigente', async () => {
    storedSub('sub_old')
    await deliver('customer.subscription.updated', { id: 'sub_new', object: 'subscription' })
    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'active' } })
    expect(prisma.subscription.upsert.mock.calls[0][0].update.stripeSubId).toBe('sub_new')
  })

  test('la guardada ya no existe en Stripe: la nueva pasa a ser la vigente', async () => {
    storedSub('sub_gone')
    await deliver('customer.subscription.updated', { id: 'sub_new', object: 'subscription' })
    expect(prisma.subscription.upsert.mock.calls[0][0].update.stripeSubId).toBe('sub_new')
  })

  test('sin suscripción guardada: se procesa', async () => {
    storedSub(null)
    await deliver('customer.subscription.updated', { id: 'sub_new', object: 'subscription' })
    expect(prisma.subscription.upsert).toHaveBeenCalled()
  })
})

describe('dos suscripciones vivas', () => {
  beforeEach(() => { inStripe.sub_dup = subObj('sub_dup', 'active'); storedSub('sub_new') })

  test('checkout completado de la segunda: no pisa la vigente y avisa al SuperAdmin', async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_2', object: 'checkout.session', subscription: 'sub_dup', metadata: { workspaceId: '10' } })
    const res = await deliver('checkout.session.completed', { id: 'cs_2', object: 'checkout.session' })
    expect(res.statusCode).toBe(200)
    expect(prisma.subscription.upsert).not.toHaveBeenCalled()
    expect(sendPlatformNotification).toHaveBeenCalledWith('duplicateSubscription', expect.objectContaining({ workspaceId: 10 }))
    expect(sendPlatformNotification).not.toHaveBeenCalledWith('paymentSuccess', expect.anything())
  })

  test('pago fallido de la segunda: el workspace no pasa a past_due', async () => {
    stripe.invoices.retrieve.mockResolvedValue({ id: 'in_9', object: 'invoice', subscription: 'sub_dup', amount_due: 100, currency: 'usd' })
    await deliver('invoice.payment_failed', { id: 'in_9', object: 'invoice' })
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })
})

test('pago cobrado de una suscripción vieja: no cambia el estado', async () => {
  storedSub('sub_new')
  stripe.invoices.retrieve.mockResolvedValue({ id: 'in_1', object: 'invoice', subscription: 'sub_old', amount_paid: 100, currency: 'usd' })
  await deliver('invoice.payment_succeeded', { id: 'in_1', object: 'invoice' })
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

describe('sincronización al volver de Stripe (POST /api/billing/sync)', () => {
  test('toma la suscripción viva aunque haya una cancelada más nueva', async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [subObj('sub_newer_cancelled', 'canceled'), subObj('sub_live', 'active')] })
    const res = { json: jest.fn() }
    await syncFromStripe({ workspace: { id: 10, status: 'past_due', stripeCustomerId: 'cus_1' } }, res, (e) => { throw e })
    expect(stripe.subscriptions.list).toHaveBeenCalledWith(expect.objectContaining({ status: 'all' }))
    expect(prisma.subscription.upsert.mock.calls[0][0].update.stripeSubId).toBe('sub_live')
    expect(res.json).toHaveBeenCalledWith({ synced: true, status: 'active' })
  })
})
