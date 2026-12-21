jest.mock('../../src/lib/prisma', () => ({
  contentPiece: { count: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
  projectFile:  { count: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
}))

jest.mock('../../src/lib/platformSettings', () => ({
  getSettings: jest.fn().mockResolvedValue({}),
  getSetting:  jest.fn(),
}))

jest.mock('../../src/services/storageStats.service', () => ({
  findOrphanImageIds:  jest.fn(),
  cleanupOrphanImages: jest.fn(),
}))

jest.mock('../../src/services/objectStorage.service', () => ({
  deleteObjects: jest.fn().mockResolvedValue({ deleted: 0 }),
}))

// Los objetos de la Nube y de Contenido pueden estar compartidos (la copia de la
// Nube apunta al objeto del asset): se borran de R2 después de las filas y solo
// si nadie más los usa. Esa verificación vive en lib/sharedObjects.js.
jest.mock('../../src/lib/sharedObjects', () => ({
  deleteUnreferencedObjects: jest.fn().mockResolvedValue({ deleted: 0, kept: 0 }),
}))

const prisma = require('../../src/lib/prisma')
const { getSetting } = require('../../src/lib/platformSettings')
const { deleteUnreferencedObjects } = require('../../src/lib/sharedObjects')
const { previewWeeklyCleanup, runWeeklyCleanup } = require('../../src/services/cleanup.service')

describe('cleanup.service — contentPiecesTrash', () => {
  beforeEach(() => jest.clearAllMocks())

  describe('previewWeeklyCleanup', () => {
    it('cuenta las piezas en la papelera más viejas que el retention configurado', async () => {
      getSetting.mockResolvedValue(30)
      prisma.contentPiece.count.mockResolvedValue(3)

      const result = await previewWeeklyCleanup(['contentPiecesTrash'])

      expect(result.contentPiecesTrash).toBe(3)
      expect(getSetting).toHaveBeenCalledWith('contentPieceTrashRetentionDays')
      const { where } = prisma.contentPiece.count.mock.calls[0][0]
      expect(where.deletedAt.lt).toBeInstanceOf(Date)
    })
  })

  describe('runWeeklyCleanup', () => {
    it('borra primero las piezas (cascade en DB) y después de R2 lo que nadie más usa', async () => {
      getSetting.mockResolvedValue(30)
      prisma.contentPiece.findMany.mockResolvedValue([
        { id: 1, assets: [{ objectKey: 'content/1/a.png', posterKey: null }] },
        { id: 2, assets: [{ objectKey: 'content/1/b.mp4', posterKey: 'content/1/b-poster.jpg' }] },
      ])
      prisma.contentPiece.deleteMany.mockResolvedValue({ count: 2 })

      const result = await runWeeklyCleanup(['contentPiecesTrash'])

      expect(deleteUnreferencedObjects).toHaveBeenCalledWith([
        'content/1/a.png', null, 'content/1/b.mp4', 'content/1/b-poster.jpg',
      ])
      expect(prisma.contentPiece.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [1, 2] } } })
      expect(prisma.contentPiece.deleteMany.mock.invocationCallOrder[0])
        .toBeLessThan(deleteUnreferencedObjects.mock.invocationCallOrder[0])
      expect(result.contentPiecesTrash).toBe(2)
    })

    it('sin piezas vencidas, no borra nada de R2 ni de la DB', async () => {
      getSetting.mockResolvedValue(30)
      prisma.contentPiece.findMany.mockResolvedValue([])
      prisma.contentPiece.deleteMany.mockResolvedValue({ count: 0 })

      const result = await runWeeklyCleanup(['contentPiecesTrash'])

      expect(deleteUnreferencedObjects).toHaveBeenCalledWith([])
      expect(result.contentPiecesTrash).toBe(0)
    })
  })
})

describe('cleanup.service — projectFilesTrash', () => {
  beforeEach(() => jest.clearAllMocks())

  describe('previewWeeklyCleanup', () => {
    it('cuenta filas (archivo o carpeta) en la papelera más viejas que el retention', async () => {
      getSetting.mockResolvedValue(30)
      prisma.projectFile.count.mockResolvedValue(4)

      const result = await previewWeeklyCleanup(['projectFilesTrash'])

      expect(result.projectFilesTrash).toBe(4)
      expect(getSetting).toHaveBeenCalledWith('projectFileTrashRetentionDays')
    })
  })

  describe('runWeeklyCleanup', () => {
    it('borra de la DB solo las raíces del subárbol (el resto cascadea) y después el R2 de cada archivo vencido', async () => {
      getSetting.mockResolvedValue(30)
      // 2 archivos vencidos en R2 (uno es hijo de una carpeta también vencida)
      prisma.projectFile.findMany
        .mockResolvedValueOnce([
          { objectKey: 'files/1/a.pdf', posterKey: null, workspaceId: 1 },
          { objectKey: 'files/1/b.mp4', posterKey: 'files/1/thumbs/b.jpg', workspaceId: 1 },
          { objectKey: 'files/1/c.png', posterKey: 'files/1/otro-archivo.png', workspaceId: 1 },
        ])
        // Solo la carpeta raíz (padre no vencido/borrado, o sin padre) es lo que se borra en DB
        .mockResolvedValueOnce([{ id: 9 }])
      prisma.projectFile.deleteMany.mockResolvedValue({ count: 1 })

      const result = await runWeeklyCleanup(['projectFilesTrash'])

      // Todas las keys, también la miniatura que apunta a otro archivo: es
      // deleteUnreferencedObjects quien decide no borrarla si esa fila sigue.
      expect(deleteUnreferencedObjects).toHaveBeenCalledWith([
        'files/1/a.pdf', null, 'files/1/b.mp4', 'files/1/thumbs/b.jpg', 'files/1/c.png', 'files/1/otro-archivo.png',
      ])
      expect(prisma.projectFile.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [9] } } })
      expect(prisma.projectFile.deleteMany.mock.invocationCallOrder[0])
        .toBeLessThan(deleteUnreferencedObjects.mock.invocationCallOrder[0])
      expect(result.projectFilesTrash).toBe(1)
    })
  })
})
