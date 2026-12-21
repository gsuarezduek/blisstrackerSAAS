/**
 * Limpieza anual de Contenido — endpoints del admin. El ZIP se baja por un link con
 * token de propósito acotado (descarga nativa del navegador, directo a disco): ese
 * token sirve solo para esa parte y nunca como sesión, y un token de sesión no
 * sirve para bajar el ZIP.
 */
jest.mock('../../src/lib/prisma', () => ({
  project: { findFirst: jest.fn() },
  contentRetentionRun: { findUnique: jest.fn() },
  contentRetentionProject: { findUnique: jest.fn(), upsert: jest.fn() },
}))
jest.mock('../../src/services/contentRetention.service', () => ({
  ...jest.requireActual('../../src/services/contentRetention.service'),
  activeRun: jest.fn(),
  collectCandidates: jest.fn(),
  purgeProjectFiles: jest.fn(),
  recordProjectPurge: jest.fn(),
}))

const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const retention = require('../../src/services/contentRetention.service')
const { verifyToken } = require('../../src/lib/jwt')
const ctrl = require('../../src/controllers/workspace/contentRetention.controller')

const RUN = { id: 9, workspaceId: 1, year: 2027 }
const candidates = {
  assets: [{
    id: 1, pieceId: 7, objectKey: 'content/1/a.jpg', posterKey: null, sizeBytes: 100, mimeType: 'image/jpeg',
    fileName: 'a.jpg', createdAt: new Date('2026-03-10'), piece: { projectId: 5, title: 'P', scheduledDate: '2026-03-12' },
  }],
  files: [],
}

function mockRes() {
  const res = { status: jest.fn(), json: jest.fn(), send: jest.fn(), setHeader: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}
const req = (over = {}) => ({
  workspace: { id: 1 }, user: { userId: 3, name: 'Ana' }, params: { projectId: '5' }, body: {}, ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  retention.activeRun.mockResolvedValue(RUN)
  retention.collectCandidates.mockResolvedValue(candidates)
  prisma.project.findFirst.mockResolvedValue({ id: 5, name: 'Cliente' })
  prisma.contentRetentionProject.findUnique.mockResolvedValue(null)
})

describe('download-link', () => {
  test('da un link con token de propósito acotado y deja anotada la descarga', async () => {
    const res = mockRes()
    await ctrl.createDownloadLink(req({ body: { part: 1 } }), res, jest.fn())

    const { url } = res.json.mock.calls[0][0]
    expect(url).toMatch(/^\/public\/content-retention\/zip\?token=/)
    const token = decodeURIComponent(url.split('token=')[1])
    expect(jwt.verify(token, process.env.JWT_SECRET)).toMatchObject({
      purpose: 'content-retention-zip', workspaceId: 1, projectId: 5, year: 2027, part: 1,
    })
    // Nunca sirve como token de sesión.
    expect(() => verifyToken(token)).toThrow()
    expect(prisma.contentRetentionProject.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ downloads: [expect.objectContaining({ part: 1, userId: 3, userName: 'Ana' })] }),
    }))
  })

  test('parte inexistente: 404 sin link', async () => {
    const res = mockRes()
    await ctrl.createDownloadLink(req({ body: { part: 2 } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(404)
    expect(prisma.contentRetentionProject.upsert).not.toHaveBeenCalled()
  })

  test('fuera de una limpieza en curso: 409', async () => {
    retention.activeRun.mockResolvedValue(null)
    const res = mockRes()
    await ctrl.createDownloadLink(req({ body: { part: 1 } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(409)
  })
})

describe('zip', () => {
  test('un token de sesión no baja el ZIP', async () => {
    const session = jwt.sign({ userId: 3, workspaceId: 1, role: 'admin' }, process.env.JWT_SECRET)
    const res = mockRes()
    await ctrl.downloadZip({ query: { token: session } }, res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(401)
  })

  test('con la limpieza ya ejecutada: 410', async () => {
    const token = jwt.sign({ purpose: 'content-retention-zip', workspaceId: 1, projectId: 5, year: 2027, part: 1 }, process.env.JWT_SECRET)
    prisma.contentRetentionRun.findUnique.mockResolvedValue({ ...RUN, purgedAt: new Date() })
    const res = mockRes()
    await ctrl.downloadZip({ query: { token } }, res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(410)
  })
})

describe('borrar ahora', () => {
  test('borra el proyecto y deja asentado quién', async () => {
    retention.purgeProjectFiles.mockResolvedValue({ bytes: 100, files: 1 })
    const res = mockRes()
    await ctrl.purgeNow(req(), res, jest.fn())
    expect(retention.purgeProjectFiles).toHaveBeenCalledWith({ workspaceId: 1, projectId: 5, year: 2027 })
    expect(retention.recordProjectPurge).toHaveBeenCalledWith(RUN, 5, { bytes: 100, files: 1 }, { id: 3, name: 'Ana' })
    expect(res.json).toHaveBeenCalledWith({ bytes: 100, files: 1 })
  })

  test('proyecto de otro workspace: 404 sin borrar nada', async () => {
    prisma.project.findFirst.mockResolvedValue(null)
    const res = mockRes()
    await ctrl.purgeNow(req(), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(404)
    expect(retention.purgeProjectFiles).not.toHaveBeenCalled()
  })

  test('fuera de una limpieza en curso: 409 sin borrar nada', async () => {
    retention.activeRun.mockResolvedValue(null)
    const res = mockRes()
    await ctrl.purgeNow(req(), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(409)
    expect(retention.purgeProjectFiles).not.toHaveBeenCalled()
  })
})
