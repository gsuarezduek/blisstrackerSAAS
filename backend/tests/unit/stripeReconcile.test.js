/**
 * Conciliación diaria con Stripe (services/stripeReconcile.service.js). Corrige solo
 * lo que alinea la base con Stripe; lo que cambia lo que se cobra se avisa al SuperAdmin.
 */
jest.mock('../../src/lib/stripe', () => ({
  subscriptions: { list: jest.fn(), retrieve: jest.fn() },
}))
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findMany: jest.fn(), update: jest.fn().mockResolvedValue({}) },
  subscription:    { upsert: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
  workspaceMember: { groupBy: jest.fn() },
}))
jest.mock('../../src/services/billingTier.service', () => ({ reconcileWorkspaceTier: jest.fn().mockResolvedValue('active') }))
jest.mock('../../src/services/email.service', () => ({
  sendPlatformNotification: jest.fn(),
  platformCard:             jest.fn((title, rows) => JSON.stringify(rows)),
  escHtml:                  jest.fn((s) => s),
}))

const stripe = require('../../src/lib/stripe')
const prisma = require('../../src/lib/prisma')
const { reconcileWorkspaceTier } = require('../../src/services/billingTier.service')
const { sendPlatformNotification } = require('../../src/services/email.service')
const { reconcileStripeBilling } = require('../../src/services/stripeReconcile.service')

const PERIOD = { current_period_start: 1764547200, current_period_end: 1767225600 }
const sub = (id, status, wsId, quantity = 3, customer = `cus_${wsId}`) =>
  ({ id, status, customer, metadata: { workspaceId: String(wsId) }, items: { data: [{ quantity }] }, ...PERIOD })
const ws = (id, extra = {}) => ({
  id, name: `WS${id}`, slug: `ws${id}`, status: 'active', billingExempt: false, stripeCustomerId: `cus_${id}`,
  subscription: { stripeSubId: `sub_${id}`, status: 'active', seats: 3 }, ...extra,
})

// Stripe: lista por estado. `live` son todas las vivas; se reparten por status.
function stripeHas(live) {
  stripe.subscriptions.list.mockImplementation(({ status }) => ({
    autoPagingToArray: async () => live.filter(s => s.status === status),
  }))
}
function dbHas(workspaces, seats = {}) {
  prisma.workspace.findMany.mockImplementation(async ({ where }) =>
    where.id ? workspaces.filter(w => where.id.in.includes(w.id) && !w.__listed) : workspaces.filter(w => !w.__extra))
  prisma.workspaceMember.groupBy.mockResolvedValue(
    Object.entries(seats).map(([workspaceId, n]) => ({ workspaceId: Number(workspaceId), _count: { _all: n } })))
}
const issueLabels = (r) => r.issues.map(i => i.label)

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

test('todo alineado: no corrige ni avisa', async () => {
  stripeHas([sub('sub_1', 'active', 1)])
  dbHas([ws(1)], { 1: 3 })
  const r = await reconcileStripeBilling()
  expect(r).toMatchObject({ checked: 1, fixes: [], issues: [] })
  expect(prisma.workspace.update).not.toHaveBeenCalled()
  expect(prisma.subscription.upsert).not.toHaveBeenCalled()
  expect(sendPlatformNotification).not.toHaveBeenCalled()
})

test('webhook perdido (pago atrasado): alinea estado y fila local, sin avisar', async () => {
  stripeHas([sub('sub_1', 'past_due', 1)])
  dbHas([ws(1)], { 1: 3 })
  const r = await reconcileStripeBilling()
  expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { status: 'past_due' } })
  expect(prisma.subscription.upsert.mock.calls[0][0].update).toMatchObject({ stripeSubId: 'sub_1', status: 'past_due', seats: 3 })
  expect(r.issues).toEqual([])
  expect(sendPlatformNotification).not.toHaveBeenCalled()
})

test('la base apunta a una suscripción vieja: pasa a la viva', async () => {
  stripeHas([sub('sub_new', 'active', 1)])
  dbHas([ws(1, { subscription: { stripeSubId: 'sub_old', status: 'cancelled', seats: 3 } })], { 1: 3 })
  await reconcileStripeBilling()
  expect(prisma.subscription.upsert.mock.calls[0][0].update.stripeSubId).toBe('sub_new')
})

test('la base la cree viva y en Stripe terminó: reglas del plan Gratis', async () => {
  stripeHas([])
  stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', status: 'canceled' })
  dbHas([ws(1)], { 1: 2 })
  const r = await reconcileStripeBilling()
  expect(prisma.subscription.update).toHaveBeenCalledWith({ where: { workspaceId: 1 }, data: { status: 'canceled' } })
  expect(reconcileWorkspaceTier).toHaveBeenCalledWith(1)
  expect(r.fixes).toHaveLength(1)
})

test('seats cobrados distintos de los activos: no toca Stripe, avisa', async () => {
  stripeHas([sub('sub_1', 'active', 1, 3)])
  dbHas([ws(1)], { 1: 5 })
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['WS1: seats distintos'])
  expect(r.issues[0].detail).toMatch(/Stripe cobra 3 y hay 5/)
  expect(sendPlatformNotification).toHaveBeenCalledWith('stripeReconcile', expect.objectContaining({ subject: expect.stringMatching(/1 diferencia/) }))
})

test('dos suscripciones vivas: avisa y no toca nada del workspace', async () => {
  stripeHas([sub('sub_1', 'active', 1), sub('sub_2', 'active', 1)])
  dbHas([ws(1)], { 1: 3 })
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['WS1: dos o más suscripciones vivas'])
  expect(prisma.subscription.upsert).not.toHaveBeenCalled()
})

test('suscripción viva de un workspace que ya no existe: huérfana, avisa', async () => {
  stripeHas([sub('sub_9', 'active', 99)])
  dbHas([])
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['Suscripción sub_9 (active) sin workspace'])
})

test('la metadata apunta a un workspace que la base no asocia con Stripe: no es huérfana', async () => {
  const w = ws(7, { stripeCustomerId: null, subscription: null, __extra: true })
  stripeHas([sub('sub_7', 'active', 7)])
  dbHas([w], { 7: 3 })
  const r = await reconcileStripeBilling()
  expect(r.issues).toEqual([])
  expect(prisma.subscription.upsert.mock.calls[0][0].create).toMatchObject({ workspaceId: 7, stripeSubId: 'sub_7' })
})

test('cancelado a mano con Stripe cobrando: avisa y no le cambia el estado', async () => {
  stripeHas([sub('sub_1', 'active', 1)])
  dbHas([ws(1, { status: 'cancelled' })], { 1: 3 })
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['WS1: está cancelado a mano y Stripe sigue cobrando'])
  expect(prisma.workspace.update).not.toHaveBeenCalled()
})

test('exento de billing con suscripción viva: avisa', async () => {
  stripeHas([sub('sub_1', 'active', 1)])
  dbHas([ws(1, { billingExempt: true })], { 1: 3 })
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['WS1: exento de billing con suscripción viva'])
})

test('un workspace que falla no corta la corrida de los demás', async () => {
  stripeHas([sub('sub_1', 'past_due', 1), sub('sub_2', 'past_due', 2)])
  dbHas([ws(1), ws(2)], { 1: 3, 2: 3 })
  prisma.workspace.update.mockRejectedValueOnce(new Error('DB caída'))
  const r = await reconcileStripeBilling()
  expect(issueLabels(r)).toEqual(['WS1: no se pudo conciliar'])
  expect(prisma.workspace.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { status: 'past_due' } })
})
