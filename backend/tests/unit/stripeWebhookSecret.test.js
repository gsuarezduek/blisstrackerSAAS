/**
 * Sin STRIPE_WEBHOOK_SECRET el webhook llamaba a constructEvent con ''. Un HMAC con
 * clave vacía lo calcula cualquiera, así que un evento inventado (checkout completado,
 * pago cobrado) pasaba la verificación y activaba un workspace sin pagar. Ahora sin
 * secreto se rechaza todo, en cualquier entorno.
 */
const Stripe = require('stripe')
const realStripe = new Stripe('sk_test_dummy')

jest.mock('../../src/lib/stripe', () => {
  const Real = jest.requireActual('stripe')
  const s = new Real('sk_test_dummy')
  return {
    webhooks:      s.webhooks,
    subscriptions: { retrieve: jest.fn() },
    invoices:      { retrieve: jest.fn() },
    checkout:      { sessions: { retrieve: jest.fn() } },
  }
})
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { update: jest.fn().mockResolvedValue({}), findUnique: jest.fn().mockResolvedValue({ name: 'Acme' }) },
  subscription:    { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
  workspaceMember: { findMany: jest.fn().mockResolvedValue([]) },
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

const stripe = require('../../src/lib/stripe')
const prisma = require('../../src/lib/prisma')
const { handleWebhook } = require('../../src/webhooks/stripe.webhook')

// Lo que mandaría un atacante: un checkout completado firmado con clave vacía.
const FORGED = JSON.stringify({
  id: 'evt_forged', object: 'event', type: 'checkout.session.completed',
  data: { object: { id: 'cs_x', object: 'checkout.session', subscription: 'sub_x', metadata: { workspaceId: '10' } } },
})

async function deliver(payload, secretForSignature) {
  const header = realStripe.webhooks.generateTestHeaderString({ payload, secret: secretForSignature })
  const res = { statusCode: 200 }
  res.status = jest.fn((c) => { res.statusCode = c; return res })
  res.json = jest.fn((b) => { res.body = b; return res })
  await handleWebhook({ headers: { 'stripe-signature': header }, body: Buffer.from(payload) }, res)
  return res
}

const ORIGINAL = process.env.STRIPE_WEBHOOK_SECRET
beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  console.error.mockRestore(); console.log.mockRestore()
  if (ORIGINAL === undefined) delete process.env.STRIPE_WEBHOOK_SECRET
  else process.env.STRIPE_WEBHOOK_SECRET = ORIGINAL
})

test('sin secreto: un evento firmado con clave vacía se rechaza (503) y no toca nada', async () => {
  delete process.env.STRIPE_WEBHOOK_SECRET
  const res = await deliver(FORGED, '')
  expect(res.statusCode).toBe(503)
  expect(prisma.stripeEvent.create).not.toHaveBeenCalled()
  expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled()
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('secreto vacío ("") cuenta como faltante', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = ''
  const res = await deliver(FORGED, '')
  expect(res.statusCode).toBe(503)
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('con secreto: la firma con clave vacía no pasa (400)', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_real'
  const res = await deliver(FORGED, '')
  expect(res.statusCode).toBe(400)
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('con secreto: un evento bien firmado se procesa', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_real'
  stripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_x', object: 'checkout.session', subscription: 'sub_x', metadata: { workspaceId: '10' } })
  stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_x', status: 'active', metadata: { workspaceId: '10' }, items: { data: [{ quantity: 1 }] } })
  const res = await deliver(FORGED, 'whsec_real')
  expect(res.statusCode).toBe(200)
  expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'active' } })
})
