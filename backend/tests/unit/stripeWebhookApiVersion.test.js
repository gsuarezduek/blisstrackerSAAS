/**
 * El endpoint del webhook en Stripe está en 2026-03-25.dahlia y el cliente fija
 * 2024-04-10. Desde 2025-03-31.basil la factura no trae `subscription` y la suscripción
 * no trae `current_period_start/end`: leídos del payload, los handlers de factura
 * cortaban sin hacer nada (sin mail de pago fallido) y subscription.updated guardaba
 * las fechas del período en null. Ahora del evento solo se toman tipo e id, y el
 * objeto se vuelve a pedir con el cliente fijado.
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
  workspace:       { update: jest.fn((a) => a), findUnique: jest.fn().mockResolvedValue({ name: 'Acme' }) },
  subscription:    { findUnique: jest.fn(), upsert: jest.fn((a) => a), updateMany: jest.fn((a) => a) },
  workspaceMember: { findMany: jest.fn().mockResolvedValue([{ user: { email: 'owner@acme.test' } }]) },
  $transaction:    jest.fn(async (ops) => ops),
  stripeEvent:     { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}), deleteMany: jest.fn().mockResolvedValue({}) },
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
const { sendPaymentFailedEmail, sendPlatformNotification } = require('../../src/services/email.service')
const { handleWebhook, invoiceSubscriptionId } = require('../../src/webhooks/stripe.webhook')

const PERIOD_START = 1764547200 // 2025-12-01
const PERIOD_END   = 1767225600 // 2026-01-01
// La suscripción como la devuelve el cliente fijado en 2024-04-10.
const PINNED_SUB = {
  id: 'sub_1', object: 'subscription', status: 'active', metadata: { workspaceId: '10' },
  current_period_start: PERIOD_START, current_period_end: PERIOD_END,
  items: { data: [{ quantity: 4 }] },
}

async function deliver(event) {
  stripe.webhooks.constructEvent.mockReturnValue(event)
  const res = { json: jest.fn(), status: jest.fn(() => res) }
  await handleWebhook({ headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}') }, res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  stripe.subscriptions.retrieve.mockResolvedValue(PINNED_SUB)
})

describe('invoiceSubscriptionId', () => {
  test('lee la forma vieja y la de basil en adelante', () => {
    expect(invoiceSubscriptionId({ subscription: 'sub_1' })).toBe('sub_1')
    expect(invoiceSubscriptionId({ parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_2' } } })).toBe('sub_2')
    expect(invoiceSubscriptionId({ subscription: { id: 'sub_3' } })).toBe('sub_3')
    expect(invoiceSubscriptionId({ parent: null })).toBeNull()
  })
})

describe('facturas con payload de dahlia', () => {
  // Así llega hoy: sin `subscription`, con `parent`.
  const dahliaInvoice = {
    id: 'in_1', object: 'invoice', amount_due: 5000, currency: 'usd',
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } },
  }

  test('pago fallido: pide la factura con el cliente fijado, marca past_due y avisa a los admins', async () => {
    stripe.invoices.retrieve.mockResolvedValue({ ...dahliaInvoice, parent: undefined, subscription: 'sub_1' })
    const res = await deliver({ type: 'invoice.payment_failed', data: { object: dahliaInvoice } })

    expect(stripe.invoices.retrieve).toHaveBeenCalledWith('in_1')
    expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1')
    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'past_due' } })
    expect(sendPaymentFailedEmail).toHaveBeenCalledWith(['owner@acme.test'], 'Acme', 10)
    expect(res.json).toHaveBeenCalledWith({ received: true })
  })

  test('pago cobrado: aunque la factura vuelva en la forma nueva, reactiva el workspace', async () => {
    stripe.invoices.retrieve.mockResolvedValue({ ...dahliaInvoice, billing_reason: 'subscription_cycle', amount_paid: 5000 })
    await deliver({ type: 'invoice.payment_succeeded', data: { object: dahliaInvoice } })

    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'active' } })
    expect(sendPlatformNotification).toHaveBeenCalledWith('paymentSuccess', expect.anything())
  })
})

describe('suscripción actualizada con payload de dahlia', () => {
  test('las fechas del período salen del objeto fijado, no quedan en null', async () => {
    const dahliaSub = { id: 'sub_1', object: 'subscription', status: 'active', metadata: { workspaceId: '10' }, items: { data: [{ quantity: 4, current_period_end: PERIOD_END }] } }
    await deliver({ type: 'customer.subscription.updated', data: { object: dahliaSub } })

    expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1')
    const { update } = prisma.subscription.upsert.mock.calls[0][0]
    expect(update.periodStart).toEqual(new Date(PERIOD_START * 1000))
    expect(update.periodEnd).toEqual(new Date(PERIOD_END * 1000))
    expect(update.seats).toBe(4)
  })
})

describe('checkout completado', () => {
  test('pide la sesión con el cliente fijado', async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_1', object: 'checkout.session', subscription: 'sub_1', metadata: { workspaceId: '10' } })
    await deliver({ type: 'checkout.session.completed', data: { object: { id: 'cs_1', object: 'checkout.session' } } })

    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_1')
    expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'active' } })
  })
})

test('un evento que no se maneja no pide nada a Stripe', async () => {
  await deliver({ type: 'customer.created', data: { object: { id: 'cus_1', object: 'customer' } } })
  expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled()
  expect(stripe.invoices.retrieve).not.toHaveBeenCalled()
})
