/**
 * lib/sharedObjects.js: el asset de Contenido y su copia en la Nube comparten el
 * objeto de R2. Borrar una fila solo borra de R2 lo que ninguna otra fila usa.
 */
jest.mock('../../src/lib/prisma', () => ({
  projectFile:  { findMany: jest.fn() },
  contentAsset: { findMany: jest.fn() },
}))
jest.mock('../../src/services/objectStorage.service', () => ({ deleteObjects: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { deleteUnreferencedObjects, referencedKeys } = require('../../src/lib/sharedObjects')

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  prisma.projectFile.findMany.mockResolvedValue([])
  prisma.contentAsset.findMany.mockResolvedValue([])
  objectStorage.deleteObjects.mockImplementation(async keys => ({ deleted: keys.length }))
})
afterEach(() => jest.restoreAllMocks())

test('sin filas que lo usen, borra el objeto', async () => {
  const r = await deleteUnreferencedObjects(['content/1/a.jpg'])
  expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['content/1/a.jpg'])
  expect(r).toEqual({ deleted: 1, kept: 0 })
})

test('si la copia de la Nube sigue usando el objeto, no lo borra', async () => {
  prisma.projectFile.findMany.mockResolvedValue([{ objectKey: 'content/1/a.mp4', posterKey: 'content/1/p.jpg' }])
  const r = await deleteUnreferencedObjects(['content/1/a.mp4', 'content/1/p.jpg', 'content/1/otro.jpg'])
  expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['content/1/otro.jpg'])
  expect(r).toEqual({ deleted: 1, kept: 2 })
})

test('un póster que es el archivo de otro asset no se borra', async () => {
  prisma.contentAsset.findMany.mockResolvedValue([{ objectKey: 'content/1/poster.jpg', posterKey: null }])
  await deleteUnreferencedObjects(['content/1/video.mp4', 'content/1/poster.jpg'])
  expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['content/1/video.mp4'])
})

test('ignora nulos y repetidos; sin keys no consulta nada', async () => {
  expect(await deleteUnreferencedObjects([null, undefined])).toEqual({ deleted: 0, kept: 0 })
  expect(prisma.projectFile.findMany).not.toHaveBeenCalled()
  await deleteUnreferencedObjects(['a/1/x', null, 'a/1/x'])
  expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['a/1/x'])
})

test('si no puede verificar el uso, no borra nada (un huérfano es barato, un archivo roto no)', async () => {
  prisma.contentAsset.findMany.mockRejectedValue(new Error('DB caída'))
  const r = await deleteUnreferencedObjects(['content/1/a.jpg'])
  expect(objectStorage.deleteObjects).not.toHaveBeenCalled()
  expect(r).toEqual({ deleted: 0, kept: 1 })
})

test('referencedKeys busca por objectKey y posterKey en las dos tablas', async () => {
  prisma.projectFile.findMany.mockResolvedValue([{ objectKey: 'x', posterKey: 'y' }])
  const used = await referencedKeys(['y', 'z'])
  expect([...used]).toEqual(['y'])
  const where = prisma.projectFile.findMany.mock.calls[0][0].where
  expect(where).toEqual({ OR: [{ objectKey: { in: ['y', 'z'] } }, { posterKey: { in: ['y', 'z'] } }] })
  expect(prisma.contentAsset.findMany.mock.calls[0][0].where).toEqual(where)
})
