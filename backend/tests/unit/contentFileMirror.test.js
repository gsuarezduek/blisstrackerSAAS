/**
 * El espejo de Contenido deja cada archivo subido a una pieza también en la Nube
 * ("<Mes>/<Pieza>/"). Desde dic 2026 la copia apunta al MISMO objeto de R2 que el
 * asset en vez de duplicarlo: se guarda una sola vez (lib/sharedObjects.js).
 */
jest.mock('../../src/lib/prisma', () => ({
  projectFile: { create: jest.fn() },
  contentPieceFile: { create: jest.fn() },
}))
jest.mock('../../src/services/objectStorage.service', () => ({
  copyObject: jest.fn(),
  putObject: jest.fn(),
}))
jest.mock('../../src/lib/projectFileTree', () => ({
  findOrCreateFolder: jest.fn(async () => 1),
}))
jest.mock('../../src/controllers/projects/projectFiles.controller', () => ({
  sanitizeName: (name) => name,
  assertWithinQuota: jest.fn(),
}))

const prisma = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { assertWithinQuota } = require('../../src/controllers/projects/projectFiles.controller')
const { mirrorAssetToArchivos } = require('../../src/services/contentFileMirror.service')

const asset = {
  id: 77, objectKey: 'content/1/a.mp4', posterKey: 'content/1/poster.jpg',
  mimeType: 'video/mp4', fileName: 'pieza.mp4', sizeBytes: 5000,
  width: 100, height: 100,
}
const params = (over = {}) => ({
  workspaceId: 1, projectId: 2, timezone: 'America/Argentina/Buenos_Aires',
  pieceId: 3, pieceTitle: 'Pieza', asset, uploaderId: 4, ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  prisma.projectFile.create.mockResolvedValue({ id: 9 })
  prisma.contentPieceFile.create.mockResolvedValue({})
})
afterEach(() => jest.restoreAllMocks())

describe('mirrorAssetToArchivos', () => {
  it('no copia nada en R2: la copia de la Nube apunta al mismo objeto y póster del asset', async () => {
    await mirrorAssetToArchivos(params())

    expect(objectStorage.copyObject).not.toHaveBeenCalled()
    expect(objectStorage.putObject).not.toHaveBeenCalled()
    expect(prisma.projectFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        objectKey: 'content/1/a.mp4', posterKey: 'content/1/poster.jpg', sizeBytes: 5000, contentAssetId: 77,
      }),
    }))
  })

  it('no pasa por la cuota de Archivos: no suma bytes nuevos', async () => {
    await mirrorAssetToArchivos(params())
    expect(assertWithinQuota).not.toHaveBeenCalled()
    expect(prisma.projectFile.create).toHaveBeenCalled()
  })

  it('marca la copia como venida de Contenido, con su pieza (la limpieza anual la reconoce así)', async () => {
    await mirrorAssetToArchivos(params())
    expect(prisma.projectFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fromContent: true, sourcePieceId: 3 }),
    }))
  })

  it('la vincula a la pieza', async () => {
    await mirrorAssetToArchivos(params())
    expect(prisma.contentPieceFile.create).toHaveBeenCalledWith({ data: { workspaceId: 1, pieceId: 3, fileId: 9, linkedById: 4 } })
  })

  it('un asset sin objeto en R2 (imagen vieja guardada en la base) no se espeja', async () => {
    await mirrorAssetToArchivos(params({ asset: { ...asset, objectKey: null } }))
    expect(prisma.projectFile.create).not.toHaveBeenCalled()
  })

  it('el poster.jpg que genera el uploader no se espeja como archivo suelto', async () => {
    await mirrorAssetToArchivos(params({ asset: { ...asset, fileName: 'poster.jpg', mimeType: 'image/jpeg' } }))
    expect(prisma.projectFile.create).not.toHaveBeenCalled()
  })

  it('nunca lanza: si falla, el asset de la pieza ya quedó confirmado', async () => {
    prisma.projectFile.create.mockRejectedValue(new Error('DB caída'))
    await expect(mirrorAssetToArchivos(params())).resolves.toBeUndefined()
  })
})
