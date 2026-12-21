/**
 * DELETE /api/projects/:id borraba las filas de la Nube, Contenido y el chat por
 * cascade, pero no los objetos de R2. Ahora se juntan las keys antes y se borran
 * recién cuando la transacción confirmó.
 */
jest.mock('../../src/lib/prisma', () => ({
  project:            { findFirst: jest.fn(), delete: jest.fn() },
  projectIntegration: { findMany: jest.fn() },
  $transaction:       jest.fn(),
}))
jest.mock('../../src/services/storagePurge.service', () => ({ collectProjectObjectKeys: jest.fn() }))
jest.mock('../../src/lib/sharedObjects', () => ({ deleteUnreferencedObjects: jest.fn() }))
jest.mock('../../src/services/youtubeRetention.service', () => ({
  hasYouTubeData: jest.fn().mockResolvedValue(false), purgeYouTubeData: jest.fn(),
}))
jest.mock('../../src/services/googleRevoke.service', () => ({
  releaseGoogleConnections: jest.fn(), GOOGLE_INTEGRATION_TYPES: [],
}))

const prisma = require('../../src/lib/prisma')
const { collectProjectObjectKeys } = require('../../src/services/storagePurge.service')
const { deleteUnreferencedObjects } = require('../../src/lib/sharedObjects')
const { remove } = require('../../src/controllers/projects/projects.controller')

function call() {
  const req = { workspace: { id: 1 }, params: { id: '10' } }
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  return remove(req, res, next).then(() => ({ res, next }))
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.projectIntegration.findMany.mockResolvedValue([])
  collectProjectObjectKeys.mockResolvedValue(['files/1/a.jpg', 'content/1/b.mp4'])
  deleteUnreferencedObjects.mockResolvedValue({ deleted: 2, kept: 0 })
})

test('proyecto inactivo: borra la base y después los objetos de R2', async () => {
  prisma.project.findFirst.mockResolvedValue({ id: 10, active: false, name: 'X' })
  prisma.$transaction.mockResolvedValue()

  const { res } = await call()

  expect(res.json).toHaveBeenCalledWith({ ok: true })
  expect(collectProjectObjectKeys).toHaveBeenCalledWith(10)
  expect(deleteUnreferencedObjects).toHaveBeenCalledWith(['files/1/a.jpg', 'content/1/b.mp4'])
  // Las keys se juntan antes de borrar las filas; los objetos, después.
  expect(collectProjectObjectKeys.mock.invocationCallOrder[0]).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0])
  expect(prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(deleteUnreferencedObjects.mock.invocationCallOrder[0])
})

test('si la transacción falla, R2 queda intacto (el proyecto sigue con sus archivos)', async () => {
  prisma.project.findFirst.mockResolvedValue({ id: 10, active: false, name: 'X' })
  prisma.$transaction.mockRejectedValue(new Error('FK'))

  const { next } = await call()

  expect(next).toHaveBeenCalled()
  expect(deleteUnreferencedObjects).not.toHaveBeenCalled()
})

test('proyecto activo: 400 y no toca nada', async () => {
  prisma.project.findFirst.mockResolvedValue({ id: 10, active: true, name: 'X' })

  const { res } = await call()

  expect(res.status).toHaveBeenCalledWith(400)
  expect(collectProjectObjectKeys).not.toHaveBeenCalled()
  expect(deleteUnreferencedObjects).not.toHaveBeenCalled()
})
