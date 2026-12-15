/**
 * Stripe entrega cada evento "al menos una vez" y reintenta ante cualquier respuesta
 * que no sea 2xx. Antes el webhook respondía 200 aunque fallara (el evento se perdía)
 * y procesaba dos veces un evento repetido (mails y avisos duplicados).
 *
 * - Un evento ya procesado se responde 200 sin repetir.
 * - Uno que otro pedido está procesando ahora → 409 (Stripe reintenta).
 * - Un intento colgado hace más de 5 minutos se retoma.
 * - Si el procesamiento falla → 500 y se suelta el evento para que el reintento lo tome.
 * - Un error que reintentar no arregla (workspace borrado) → 200, dado por procesado.
 */
// constructEvent está mockeado; sin secreto el webhook ni lo llama (ver stripeWebhookSecret.test.js).
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
jest.mock('../../src/lib/stripe', () => ({
  webhooks:      { constructEvent: jest.fn() },
  subscriptions: { retrieve: jest.fn() },
  invoices:      { retrieve: jest.fn() },
  checkout:      { sessions: { retrieve: jest.fn() } },
}))
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { update: jest.fn(), findUnique: jest.fn().mockResolvedValue({ name: 'Acme' }) },
  subscription:    { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
  workspaceMember: { findMany: jest.fn().mockResolvedValue([]) },
  $transaction:    jest.fn(async (ops) => ops),
  stripeEvent:     { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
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

const EVENT = { id: 'evt_1', type: 'invoice.payment_failed', data: { object: { id: 'in_1', object: 'invoice' } } }
const duplicateKey = Object.assign(new Error('Unique constraint'), { code: 'P2002' })

async function deliver(event = EVENT) {
  stripe.webhooks.constructEvent.mockReturnValue(event)
  const res = { statusCode: 200 }
  res.status = jest.fn((c) => { res.statusCode = c; return res })
  res.json = jest.fn((b) => { res.body = b; return res })
  await handleWebhook({ headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}') }, res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  stripe.invoices.retrieve.mockResolvedValue({ id: 'in_1', subscription: 'sub_1', amount_due: 100, currency: 'usd' })
  stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', metadata: { workspaceId: '10' } })
  prisma.stripeEvent.create.mockResolvedValue({})
  prisma.stripeEvent.update.mockResolvedValue({})
  prisma.stripeEvent.deleteMany.mockResolvedValue({ count: 1 })
  prisma.workspace.update.mockResolvedValue({})
})
afterEach(() => { console.error.mockRestore(); console.warn.mockRestore() })

test('primera vez: procesa, deja el evento cerrado y responde 200', async () => {
  const res = await deliver()
  expect(prisma.stripeEvent.create).toHaveBeenCalledWith({ data: { id: 'evt_1', type: 'invoice.payment_failed' } })
  expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'past_due' } })
  expect(prisma.stripeEvent.update).toHaveBeenCalledWith({ where: { id: 'evt_1' }, data: { processedAt: expect.any(Date) } })
  expect(res.statusCode).toBe(200)
})

test('repetido y ya procesado: 200 sin volver a procesar', async () => {
  prisma.stripeEvent.create.mockRejectedValue(duplicateKey)
  prisma.stripeEvent.findUnique.mockResolvedValue({ id: 'evt_1', processedAt: new Date() })
  const res = await deliver()
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ received: true, duplicate: true })
  expect(stripe.invoices.retrieve).not.toHaveBeenCalled()
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('repetido mientras otro pedido lo procesa: 409 para que Stripe reintente', async () => {
  prisma.stripeEvent.create.mockRejectedValue(duplicateKey)
  prisma.stripeEvent.findUnique.mockResolvedValue({ id: 'evt_1', processedAt: null, claimedAt: new Date() })
  prisma.stripeEvent.updateMany.mockResolvedValue({ count: 0 })
  const res = await deliver()
  expect(res.statusCode).toBe(409)
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('intento colgado hace más de 5 minutos: se retoma', async () => {
  prisma.stripeEvent.create.mockRejectedValue(duplicateKey)
  prisma.stripeEvent.findUnique.mockResolvedValue({ id: 'evt_1', processedAt: null })
  prisma.stripeEvent.updateMany.mockResolvedValue({ count: 1 })
  const res = await deliver()
  const { where } = prisma.stripeEvent.updateMany.mock.calls[0][0]
  expect(where.claimedAt.lt.getTime()).toBeLessThanOrEqual(Date.now() - 5 * 60 * 1000)
  expect(prisma.workspace.update).toHaveBeenCalled()
  expect(res.statusCode).toBe(200)
})

test('falla el procesamiento: 500 y se suelta el evento', async () => {
  stripe.invoices.retrieve.mockRejectedValue(Object.assign(new Error('Stripe caído'), { type: 'StripeConnectionError' }))
  const res = await deliver()
  expect(res.statusCode).toBe(500)
  expect(prisma.stripeEvent.deleteMany).toHaveBeenCalledWith({ where: { id: 'evt_1', processedAt: null } })
  expect(prisma.stripeEvent.update).not.toHaveBeenCalled()
})

test('no se puede registrar el evento: 500 sin procesar', async () => {
  prisma.stripeEvent.create.mockRejectedValue(new Error('DB caída'))
  const res = await deliver()
  expect(res.statusCode).toBe(500)
  expect(stripe.invoices.retrieve).not.toHaveBeenCalled()
})

test('workspace borrado (P2025): 200 y queda dado por procesado', async () => {
  prisma.workspace.update.mockRejectedValue(Object.assign(new Error('Record not found'), { code: 'P2025' }))
  const res = await deliver()
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ received: true, skipped: true })
  expect(prisma.stripeEvent.update).toHaveBeenCalled()
  expect(prisma.stripeEvent.deleteMany).not.toHaveBeenCalled()
})

test('tipo que no se maneja: 200 sin guardar nada', async () => {
  const res = await deliver({ id: 'evt_2', type: 'customer.created', data: { object: { id: 'cus_1', object: 'customer' } } })
  expect(res.statusCode).toBe(200)
  expect(prisma.stripeEvent.create).not.toHaveBeenCalled()
})
