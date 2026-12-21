/**
 * Borrar un workspace eliminaba la fila local de la suscripción sin llamar a Stripe:
 * Stripe seguía cobrando todos los meses a un workspace que ya no existía. Ahora
 * executeWorkspaceDeletion (el motor de los tres caminos: baja del owner a las 48 h,
 * borrado desde SuperAdmin y baja por inactividad) cancela primero en Stripe, al
 * instante y sin prorrateo, y si Stripe falla no borra nada.
 */
jest.mock('../../src/lib/stripe', () => ({
  subscriptions: { list: jest.fn(), retrieve: jest.fn(), cancel: jest.fn() },
}))
// Prisma simulado: cualquier tabla y método existen y devuelven vacío.
jest.mock('../../src/lib/prisma', () => {
  const models = {}
  const model = (name) => models[name] ??= new Proxy({}, {
    get: (t, method) => t[method] ??= jest.fn().mockResolvedValue(method === 'findMany' ? [] : null),
  })
  return new Proxy({}, {
    get: (_, name) => name === '$transaction' ? (models.$transaction ??= jest.fn(async (ops) => ops)) : model(name),
  })
})
jest.mock('../../src/services/googleRevoke.service', () => ({
  releaseGoogleConnections: jest.fn().mockResolvedValue({ revoked: 0 }), GOOGLE_INTEGRATION_TYPES: [],
}))
jest.mock('../../src/services/objectStorage.service', () => ({ deleteObjects: jest.fn() }))
jest.mock('../../src/services/storagePurge.service', () => ({ purgeWorkspaceObjects: jest.fn() }))
jest.mock('../../src/services/email.service', () => ({
  sendWorkspaceDeletionWarning: jest.fn(), sendPlatformNotification: jest.fn(), platformCard: jest.fn(), escHtml: jest.fn(s => s),
}))
jest.mock('../../src/services/workspaceSeed.service', () => ({ seedWorkspace: jest.fn(), removeDemoProject: jest.fn() }))

const stripe = require('../../src/lib/stripe')
const prisma = require('../../src/lib/prisma')
const { purgeWorkspaceObjects } = require('../../src/services/storagePurge.service')
const { executeWorkspaceDeletion } = require('../../src/controllers/workspace/deletion.controller')

const sub = (id, status) => ({ id, status })

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  prisma.workspace.findUnique.mockResolvedValue({ stripeCustomerId: 'cus_1' })
  prisma.subscription.findUnique.mockResolvedValue({ stripeSubId: 'sub_live' })
  prisma.workspace.delete.mockResolvedValue({})
  stripe.subscriptions.list.mockResolvedValue({ data: [sub('sub_live', 'active'), sub('sub_old', 'canceled')] })
  stripe.subscriptions.cancel.mockResolvedValue({})
  purgeWorkspaceObjects.mockResolvedValue({ deleted: 3 })
})
afterEach(() => jest.restoreAllMocks())

test('cancela la suscripción viva al instante y sin prorrateo, y después borra', async () => {
  await executeWorkspaceDeletion(10)
  expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(1)
  expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_live', expect.objectContaining({ invoice_now: false, prorate: false }))
  expect(prisma.workspace.delete).toHaveBeenCalledWith({ where: { id: 10 } })
  // Stripe va antes que cualquier borrado.
  expect(stripe.subscriptions.cancel.mock.invocationCallOrder[0])
    .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0])
})

test('si Stripe falla al cancelar: error claro y no se borra nada', async () => {
  stripe.subscriptions.cancel.mockRejectedValue(new Error('Stripe caído'))
  await expect(executeWorkspaceDeletion(10)).rejects.toMatchObject({
    status: 502, message: expect.stringMatching(/no se pudo cancelar la suscripción en Stripe.*no se borró/i),
  })
  expect(prisma.$transaction).not.toHaveBeenCalled()
  expect(prisma.workspace.delete).not.toHaveBeenCalled()
})

test('si Stripe falla al listar: tampoco se borra', async () => {
  stripe.subscriptions.list.mockRejectedValue(new Error('timeout'))
  await expect(executeWorkspaceDeletion(10)).rejects.toThrow(/no se borró/)
  expect(prisma.workspace.delete).not.toHaveBeenCalled()
})

test('la suscripción guardada colgada de otro customer también se cancela', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [] })
  stripe.subscriptions.retrieve.mockResolvedValue(sub('sub_live', 'past_due'))
  await executeWorkspaceDeletion(10)
  expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_live', expect.anything())
})

test('suscripción guardada que ya no existe en Stripe: borra igual', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [] })
  stripe.subscriptions.retrieve.mockRejectedValue(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }))
  await executeWorkspaceDeletion(10)
  expect(stripe.subscriptions.cancel).not.toHaveBeenCalled()
  expect(prisma.workspace.delete).toHaveBeenCalled()
})

test('workspace sin Stripe (trial, Gratis, bliss): no llama a Stripe', async () => {
  prisma.workspace.findUnique.mockResolvedValue({ stripeCustomerId: null })
  prisma.subscription.findUnique.mockResolvedValue(null)
  await executeWorkspaceDeletion(10)
  expect(stripe.subscriptions.list).not.toHaveBeenCalled()
  expect(prisma.workspace.delete).toHaveBeenCalled()
})

test('solo suscripciones ya terminadas: no cancela nada y borra', async () => {
  stripe.subscriptions.list.mockResolvedValue({ data: [sub('sub_old', 'canceled'), sub('sub_x', 'incomplete_expired')] })
  prisma.subscription.findUnique.mockResolvedValue({ stripeSubId: 'sub_old' })
  stripe.subscriptions.retrieve.mockResolvedValue(sub('sub_old', 'canceled'))
  await executeWorkspaceDeletion(10)
  expect(stripe.subscriptions.cancel).not.toHaveBeenCalled()
  expect(prisma.workspace.delete).toHaveBeenCalled()
})

// Los archivos en R2 (Nube, Contenido, Chat, WhatsApp, Finanzas, Mailing) se
// quedaban huérfanos: la base los borraba por cascade y R2 no.
test('borra los archivos de R2 del workspace, recién después de borrar la fila', async () => {
  await executeWorkspaceDeletion(10)
  expect(purgeWorkspaceObjects).toHaveBeenCalledWith(10)
  expect(prisma.workspace.delete.mock.invocationCallOrder[0])
    .toBeLessThan(purgeWorkspaceObjects.mock.invocationCallOrder[0])
})

test('si falla la limpieza de R2, el borrado igual se completa', async () => {
  purgeWorkspaceObjects.mockRejectedValue(new Error('R2 caído'))
  await expect(executeWorkspaceDeletion(10)).resolves.toBeUndefined()
  expect(prisma.workspace.delete).toHaveBeenCalled()
})

test('si Stripe falla, tampoco se toca R2', async () => {
  stripe.subscriptions.cancel.mockRejectedValue(new Error('Stripe caído'))
  await expect(executeWorkspaceDeletion(10)).rejects.toThrow()
  expect(purgeWorkspaceObjects).not.toHaveBeenCalled()
})
