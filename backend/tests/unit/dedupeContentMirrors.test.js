/**
 * scripts/dedupe-content-mirrors.js: pasa las copias viejas de Contenido (duplicadas
 * con copyObject) al modelo de objeto compartido. Corre contra producción y borra
 * de R2, así que ante cualquier duda no toca nada.
 */
jest.mock('../../src/lib/prisma', () => ({
  projectFile:  { findMany: jest.fn(), update: jest.fn() },
  contentAsset: { findMany: jest.fn() },
  $disconnect:  jest.fn(),
}))
jest.mock('../../src/services/objectStorage.service', () => ({
  isConfigured: jest.fn(() => true),
  headObject: jest.fn(),
}))
jest.mock('../../src/lib/sharedObjects', () => ({ deleteUnreferencedObjects: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { deleteUnreferencedObjects } = require('../../src/lib/sharedObjects')
const { dedupeContentMirrors } = require('../../scripts/dedupe-content-mirrors')

const copy = { id: 1, objectKey: 'files/1/copia.mp4', posterKey: 'files/1/thumbs/p.jpg', sizeBytes: 500, mimeType: 'video/mp4', sourcePieceId: 3 }
const asset = { id: 9, objectKey: 'content/1/orig.mp4', posterKey: 'content/1/poster.jpg' }
const heads = map => objectStorage.headObject.mockImplementation(async key => map[key] ?? null)
const run = apply => dedupeContentMirrors({ apply, log: () => {} })

beforeEach(() => {
  jest.clearAllMocks()
  objectStorage.isConfigured.mockReturnValue(true)
  prisma.projectFile.findMany.mockResolvedValue([copy])
  prisma.contentAsset.findMany.mockResolvedValue([asset])
  deleteUnreferencedObjects.mockResolvedValue({ deleted: 2, kept: 0 })
})

test('mismo ETag: la copia pasa a apuntar al objeto del asset y se borra la vieja', async () => {
  heads({ [copy.objectKey]: { etag: '"abc"', size: 500 }, [asset.objectKey]: { etag: '"abc"', size: 500 } })
  const stats = await run(true)
  expect(prisma.projectFile.update).toHaveBeenCalledWith({
    where: { id: 1 },
    data: { objectKey: 'content/1/orig.mp4', posterKey: 'content/1/poster.jpg', contentAssetId: 9 },
  })
  expect(deleteUnreferencedObjects).toHaveBeenCalledWith(['files/1/copia.mp4', 'files/1/thumbs/p.jpg'])
  expect(stats).toMatchObject({ unified: 1, freedBytes: 500 })
})

test('dry-run: cuenta pero no escribe nada', async () => {
  heads({ [copy.objectKey]: { etag: '"abc"', size: 500 }, [asset.objectKey]: { etag: '"abc"', size: 500 } })
  const stats = await run(false)
  expect(stats.unified).toBe(1)
  expect(prisma.projectFile.update).not.toHaveBeenCalled()
  expect(deleteUnreferencedObjects).not.toHaveBeenCalled()
})

test('ETag distinto o ausente: no toca nada', async () => {
  heads({ [copy.objectKey]: { etag: '"abc"', size: 500 }, [asset.objectKey]: { etag: '"xyz"', size: 500 } })
  expect((await run(true)).unified).toBe(0)
  heads({ [copy.objectKey]: { etag: null, size: 500 }, [asset.objectKey]: { etag: null, size: 500 } })
  expect((await run(true)).unified).toBe(0)
  expect(prisma.projectFile.update).not.toHaveBeenCalled()
})

test('si falta el objeto del asset, la copia queda como está', async () => {
  heads({ [copy.objectKey]: { etag: '"abc"', size: 500 } })
  await run(true)
  expect(prisma.projectFile.update).not.toHaveBeenCalled()
})

test('copia rota (sin objeto) con asset sano: la repara sin contar bytes liberados', async () => {
  heads({ [asset.objectKey]: { etag: '"abc"', size: 500 } })
  const stats = await run(true)
  expect(stats).toMatchObject({ repaired: 1, unified: 0, freedBytes: 0 })
  expect(prisma.projectFile.update).toHaveBeenCalled()
})

test('un asset se comparte con una sola copia', async () => {
  prisma.projectFile.findMany.mockResolvedValue([copy, { ...copy, id: 2, objectKey: 'files/1/copia2.mp4' }])
  heads({
    [copy.objectKey]: { etag: '"abc"', size: 500 }, 'files/1/copia2.mp4': { etag: '"abc"', size: 500 },
    [asset.objectKey]: { etag: '"abc"', size: 500 },
  })
  const stats = await run(true)
  expect(stats.unified).toBe(1)
  expect(prisma.projectFile.update).toHaveBeenCalledTimes(1)
})

test('solo busca assets de la misma pieza, mismo tamaño y tipo, que no estén ya compartidos', async () => {
  heads({})
  await run(false)
  expect(prisma.contentAsset.findMany.mock.calls[0][0].where).toMatchObject({
    pieceId: 3, sizeBytes: 500, mimeType: 'video/mp4', sharedFiles: { none: {} },
  })
})
