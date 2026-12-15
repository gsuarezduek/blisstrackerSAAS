/**
 * POST /api/billing/checkout creaba siempre un checkout nuevo. Con una suscripción viva
 * (por ejemplo past_due, donde la pantalla ofrecía "Reactivar suscripción"), pagar ese
 * checkout dejaba DOS suscripciones cobrándose. Ahora:
 * - con una suscripción viva en Stripe no se crea checkout: se manda a pagar la factura
 *   pendiente o al Customer Portal;
 * - sin suscripción viva, antes de crear el checkout se vencen los que quedaron abiertos
 *   (dos pestañas no pueden terminar en dos suscripciones).
 */
jest.mock('../../src/lib/stripe', () => ({
  customers:     { create: jest.fn() },
  subscriptions: { list: jest.fn() },
  checkout:      { sessions: { create: jest.fn(), list: jest.fn(), expire: jest.fn() } },
  billingPortal: { sessions: { create: jest.fn() } },
}))
jest.mock('../../src/lib/prisma', () => ({
  workspaceMember: { count: jest.fn().mockResolvedValue(3) },
  workspace:       { update: jest.fn(), findUnique: jest.fn().mockResolvedValue({ invitationCode: null }) },
}))
jest.mock('../../src/lib/platformSettings', () => ({ getSetting: jest.fn() }))

const stripe = require('../../src/lib/stripe')
const { createCheckout } = require('../../src/controllers/billing.controller')

function call(workspace = { id: 10, slug: 'acme', name: 'Acme', stripeCustomerId: 'cus_1' }) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    createCheckout({ workspace, workspaceMember: { role: 'owner' } }, res, reject)
  })
}

const sub = (status, latest_invoice = null) => ({ id: `sub_${status}`, status, latest_invoice })

beforeEach(() => {
  jest.clearAllMocks()
  stripe.subscriptions.list.mockResolvedValue({ data: [] })
  stripe.checkout.sessions.list.mockResolvedValue({ data: [] })
  stripe.checkout.sessions.create.mockResolvedValue({ url: 'https://checkout.stripe.test/new' })
  stripe.billingPortal.sessions.create.mockResolvedValue({ url: 'https://billing.stripe.test/portal' })
})

test('pago pendiente con factura abierta: manda a pagarla, sin checkout nuevo', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [
    sub('canceled'),
    sub('past_due', { id: 'in_1', status: 'open', hosted_invoice_url: 'https://invoice.stripe.test/in_1' }),
  ] })
  const res = await call()
  expect(stripe.subscriptions.list).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1', status: 'all', expand: ['data.latest_invoice'] }))
  expect(res.body).toEqual({ url: 'https://invoice.stripe.test/in_1', existing: true, action: 'pay_invoice', subscriptionStatus: 'past_due' })
  expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
})

test.each(['active', 'trialing', 'unpaid', 'incomplete', 'paused'])('suscripción %s sin factura abierta: Customer Portal', async (status) => {
  stripe.subscriptions.list.mockResolvedValue({ data: [sub(status, { id: 'in_2', status: 'paid' })] })
  const res = await call()
  expect(res.body).toMatchObject({ url: 'https://billing.stripe.test/portal', existing: true, action: 'portal' })
  expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith({ customer: 'cus_1', return_url: expect.stringMatching(/\/billing$/) })
  expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
})

test('solo suscripciones canceladas o vencidas: vence los checkouts abiertos y crea uno nuevo', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [sub('canceled'), sub('incomplete_expired')] })
  stripe.checkout.sessions.list.mockResolvedValue({ data: [{ id: 'cs_old1' }, { id: 'cs_old2' }] })
  const res = await call()
  expect(stripe.checkout.sessions.list).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1', status: 'open' }))
  expect(stripe.checkout.sessions.expire.mock.calls.map(c => c[0])).toEqual(['cs_old1', 'cs_old2'])
  expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1', line_items: [expect.objectContaining({ quantity: 3 })] }))
  expect(res.body).toEqual({ url: 'https://checkout.stripe.test/new' })
})

test('si no se puede vencer un checkout abierto, no se crea otro', async () => {
  stripe.checkout.sessions.list.mockResolvedValue({ data: [{ id: 'cs_old' }] })
  stripe.checkout.sessions.expire.mockRejectedValue(new Error('Stripe caído'))
  await expect(call()).rejects.toThrow('Stripe caído')
  expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
})

test('workspace sin customer: lo crea y sigue al checkout', async () => {
  stripe.customers.create.mockResolvedValue({ id: 'cus_new' })
  const res = await call({ id: 10, slug: 'acme', name: 'Acme', stripeCustomerId: null })
  expect(stripe.subscriptions.list).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_new' }))
  expect(stripe.checkout.sessions.create).toHaveBeenCalled()
  expect(res.body.url).toBe('https://checkout.stripe.test/new')
})
