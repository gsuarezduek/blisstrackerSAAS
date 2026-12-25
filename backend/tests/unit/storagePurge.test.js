/**
 * Borrar en duro un proyecto o un workspace limpiaba la base por cascade pero
 * dejaba los objetos en R2 para siempre: seguían costando y ya no aparecían en
 * ningún conteo. Ver services/storagePurge.service.js.
 */
process.env.R2_ACCOUNT_ID = 'acc'
process.env.R2_ACCESS_KEY_ID = 'key'
process.env.R2_SECRET_ACCESS_KEY = 'secret'
process.env.R2_BUCKET = 'bucket'
process.env.R2_PUBLIC_BASE = 'https://cdn.test'

const mockSend = jest.fn()
jest.mock('@aws-sdk/client-s3', () => {
  const cmd = (type) => class { constructor(input) { this.type = type; this.input = input } }
  return {
    S3Client: class { send(c) { return mockSend(c) } },
    PutObjectCommand: cmd('put'), CopyObjectCommand: cmd('copy'), DeleteObjectsCommand: cmd('deleteMany'),
    DeleteObjectCommand: cmd('delete'), HeadObjectCommand: cmd('head'), GetObjectCommand: cmd('get'),
    ListObjectsV2Command: cmd('list'),
  }
})
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }))
jest.mock('../../src/lib/prisma', () => ({
  projectFile:    { findMany: jest.fn() },
  contentAsset:   { findMany: jest.fn() },
  chatAttachment: { findMany: jest.fn() },
  whatsappMedia: { findMany: jest.fn() },
  whatsappBotDocument: { findMany: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { collectProjectObjectKeys, purgeWorkspaceObjects, WORKSPACE_PREFIXES } = require('../../src/services/storagePurge.service')

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('collectProjectObjectKeys', () => {
  test('junta Nube (con miniaturas), Contenido (con pósters) y adjuntos del chat, sin nulos', async () => {
    prisma.projectFile.findMany.mockResolvedValue([
      { objectKey: 'files/1/a.jpg', posterKey: 'files/1/thumbs/a.webp' },
      { objectKey: null, posterKey: null }, // carpeta
    ])
    prisma.contentAsset.findMany.mockResolvedValue([
      { objectKey: 'content/1/v.mp4', posterKey: 'content/1/p.jpg' },
      { objectKey: null, posterKey: null }, // imagen legacy en la base
    ])
    prisma.chatAttachment.findMany.mockResolvedValue([{ objectKey: 'chat/1/x.pdf' }])
    prisma.whatsappMedia.findMany.mockResolvedValue([{ objectKey: 'whatsapp/1/m.jpg' }, { objectKey: null }])
    prisma.whatsappBotDocument.findMany.mockResolvedValue([{ objectKey: 'whatsapp-bot-doc/1/d.pdf' }])

    const keys = await collectProjectObjectKeys(10)

    expect(keys.sort()).toEqual([
      'chat/1/x.pdf', 'content/1/p.jpg', 'content/1/v.mp4', 'files/1/a.jpg', 'files/1/thumbs/a.webp',
      'whatsapp-bot-doc/1/d.pdf', 'whatsapp/1/m.jpg',
    ])
    // El WhatsApp del proyecto: adjuntos de las conversaciones de sus números y documentos del bot.
    expect(prisma.whatsappMedia.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { message: { conversation: { account: { projectId: 10 } } } },
    }))
    expect(prisma.whatsappBotDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { projectId: 10 } }))
    // La papelera y los pendientes también: el filtro es solo por proyecto.
    expect(prisma.projectFile.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { projectId: 10 } }))
    expect(prisma.contentAsset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { piece: { projectId: 10 } } }))
    expect(prisma.chatAttachment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { message: { channel: { projectId: 10 } } },
    }))
  })
})

describe('purgeWorkspaceObjects', () => {
  test('borra cada prefijo del workspace, siempre con la barra final', async () => {
    const spy = jest.spyOn(objectStorage, 'deleteByPrefix').mockResolvedValue({ deleted: 2 })
    const { deleted } = await purgeWorkspaceObjects(1)
    expect(spy.mock.calls.map(c => c[0])).toEqual(WORKSPACE_PREFIXES.map(p => `${p}/1/`))
    expect(deleted).toBe(2 * WORKSPACE_PREFIXES.length)
  })

  test('nunca toca prefijos compartidos (social, avatars)', () => {
    expect(WORKSPACE_PREFIXES).not.toContain('social')
    expect(WORKSPACE_PREFIXES).not.toContain('avatars')
  })

  test('un id inválido no borra nada (evita un prefijo "files/undefined/")', async () => {
    const spy = jest.spyOn(objectStorage, 'deleteByPrefix')
    await expect(purgeWorkspaceObjects(undefined)).rejects.toThrow(/inválido/)
    await expect(purgeWorkspaceObjects(0)).rejects.toThrow(/inválido/)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('objectStorage.deleteByPrefix', () => {
  test('rechaza un prefijo sin barra final ("files/1" también agarraría "files/12/")', async () => {
    await expect(objectStorage.deleteByPrefix('files/1')).rejects.toThrow(/terminar en "\/"/)
    await expect(objectStorage.deleteByPrefix('/')).rejects.toThrow()
    expect(mockSend).not.toHaveBeenCalled()
  })

  test('recorre todas las páginas del listado y borra cada una', async () => {
    mockSend.mockImplementation(async (c) => {
      if (c.type === 'list' && !c.input.ContinuationToken) {
        return { Contents: [{ Key: 'files/1/a' }, { Key: 'files/1/b' }], IsTruncated: true, NextContinuationToken: 't2' }
      }
      if (c.type === 'list') return { Contents: [{ Key: 'files/1/c' }], IsTruncated: false }
      return {} // deleteMany sin errores
    })

    const { deleted } = await objectStorage.deleteByPrefix('files/1/')

    expect(deleted).toBe(3)
    const lists = mockSend.mock.calls.map(c => c[0]).filter(c => c.type === 'list')
    expect(lists.map(c => c.input.Prefix)).toEqual(['files/1/', 'files/1/'])
    const deletes = mockSend.mock.calls.map(c => c[0]).filter(c => c.type === 'deleteMany')
    expect(deletes.flatMap(c => c.input.Delete.Objects.map(o => o.Key))).toEqual(['files/1/a', 'files/1/b', 'files/1/c'])
  })

  test('si R2 falla al listar no lanza: devuelve lo que alcanzó a borrar', async () => {
    mockSend.mockRejectedValue(new Error('R2 caído'))
    await expect(objectStorage.deleteByPrefix('files/1/')).resolves.toEqual({ deleted: 0 })
  })
})
