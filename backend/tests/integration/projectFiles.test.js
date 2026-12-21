jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  project:         { findFirst: jest.fn(), findUnique: jest.fn() },
  projectFile:      {
    findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(),
    aggregate: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(),
    deleteMany: jest.fn(), updateMany: jest.fn(),
  },
  // lib/sharedObjects.js pregunta si otra fila sigue usando el objeto antes de borrarlo de R2.
  contentAsset:     { findMany: jest.fn().mockResolvedValue([]) },
  $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
  $transaction: jest.fn(arg => (typeof arg === 'function' ? arg(require('../../src/lib/prisma')) : Promise.all(arg))),
}))

jest.mock('../../src/services/objectStorage.service', () => ({
  isConfigured:    jest.fn(),
  buildKey:        jest.fn(),
  presignPut:      jest.fn(),
  presignGet:      jest.fn(),
  putObject:       jest.fn(),
  headObject:      jest.fn(),
  getObjectHead:   jest.fn(),
  getObjectStream: jest.fn(),
  putObject:       jest.fn(),
  deleteObject:    jest.fn(),
  deleteObjects:   jest.fn(),
  publicUrl:       jest.fn(key => `https://cdn.example.com/${key}`),
}))

jest.mock('../../src/lib/platformSettings', () => ({
  getSettings: jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { getSettings } = require('../../src/lib/platformSettings')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 7
const BASE           = `/api/projects/${PROJECT_ID}/files`

function authHeader(userId = 1, role = 'admin') {
  const token = jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Ana', email: 'a@t.com' },
    SECRET,
  )
  return `Bearer ${token}`
}

function req(method, url) {
  return request(app)[method](url)
    .set('Authorization', authHeader())
    .set('X-Workspace', WORKSPACE_SLUG)
}

function mockBase({ workspaceRole = 'admin', filesEnabled } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss',
    disabledFeatureKeys: '[]',
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: workspaceRole, active: true }],
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 1, role: workspaceRole, active: true })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  prisma.project.findUnique.mockResolvedValue({ filesEnabled: filesEnabled === undefined ? true : filesEnabled })
}

function mockNoQuotaLimit() {
  getSettings.mockResolvedValue({ projectFilesMaxMbPerWorkspace: 0 })
}

const dbItem = (over = {}) => ({
  id: 1, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, parentId: null,
  type: 'file', name: 'archivo.pdf', status: 'ready', mimeType: 'application/pdf',
  objectKey: 'files/1/xyz.pdf', posterKey: null, sizeBytes: 1000,
  width: null, height: null, uploadedById: 1, uploadedBy: { id: 1, name: 'Ana' },
  createdAt: new Date(), confirmedAt: new Date(),
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.contentAsset.findMany.mockResolvedValue([])
  mockNoQuotaLimit()
  objectStorage.isConfigured.mockReturnValue(true)
  objectStorage.buildKey.mockReturnValue('files/1/new-uuid.pdf')
  objectStorage.presignPut.mockResolvedValue('https://r2.example.com/presigned-put-url')
})

describe('GET /files', () => {
  it('lista carpetas y archivos, carpetas primero', async () => {
    mockBase()
    prisma.projectFile.findMany.mockResolvedValue([
      dbItem({ id: 2, type: 'folder', name: 'Zeta', mimeType: null, objectKey: null }),
      dbItem({ id: 1, type: 'file', name: 'archivo.pdf' }),
    ])

    const res = await req('get', BASE)

    expect(res.status).toBe(200)
    expect(res.body.folders).toHaveLength(1)
    expect(res.body.files).toHaveLength(1)
    expect(res.body.path).toEqual([])
  })

  it('403 si filesEnabled está apagado', async () => {
    mockBase({ filesEnabled: false })
    const res = await req('get', BASE)
    expect(res.status).toBe(403)
  })
})

describe('POST /files/folders', () => {
  it('crea una carpeta en la raíz', async () => {
    mockBase()
    prisma.projectFile.create.mockResolvedValue(dbItem({ id: 5, type: 'folder', name: 'Briefs', mimeType: null }))

    const res = await req('post', `${BASE}/folders`).send({ name: 'Briefs' })

    expect(res.status).toBe(201)
    expect(res.body.type).toBe('folder')
    expect(prisma.projectFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, type: 'folder', name: 'Briefs', parentId: null }),
    }))
  })

  it('400 sin nombre', async () => {
    mockBase()
    const res = await req('post', `${BASE}/folders`).send({})
    expect(res.status).toBe(400)
    expect(prisma.projectFile.create).not.toHaveBeenCalled()
  })

  it('404 si la carpeta padre no existe', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('post', `${BASE}/folders`).send({ name: 'Sub', parentId: 999 })
    expect(res.status).toBe(404)
  })
})

describe('POST /files/presign', () => {
  it('crea un archivo pending y devuelve la URL firmada', async () => {
    mockBase()
    prisma.projectFile.count.mockResolvedValue(0)
    prisma.projectFile.create.mockResolvedValue(dbItem({ status: 'pending' }))

    const res = await req('post', `${BASE}/presign`).send({ name: 'archivo.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })

    expect(res.status).toBe(201)
    expect(res.body).toEqual({ fileId: 1, uploadUrl: 'https://r2.example.com/presigned-put-url', expiresIn: 900 })
    expect(prisma.projectFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'file', status: 'pending', objectKey: 'files/1/new-uuid.pdf' }),
    }))
  })

  it('acepta application/octet-stream (típico de .psd/.ai)', async () => {
    mockBase()
    prisma.projectFile.count.mockResolvedValue(0)
    prisma.projectFile.create.mockResolvedValue(dbItem({ mimeType: 'application/octet-stream' }))

    const res = await req('post', `${BASE}/presign`).send({ name: 'diseño.psd', mimeType: 'application/octet-stream', sizeBytes: 1000 })
    expect(res.status).toBe(201)
  })

  it('400 con un tipo denylisteado (text/html)', async () => {
    mockBase()
    const res = await req('post', `${BASE}/presign`).send({ name: 'x.html', mimeType: 'text/html', sizeBytes: 1000 })
    expect(res.status).toBe(400)
    expect(prisma.projectFile.create).not.toHaveBeenCalled()
  })

  it('400 con un SVG (riesgo XSS)', async () => {
    mockBase()
    const res = await req('post', `${BASE}/presign`).send({ name: 'x.svg', mimeType: 'image/svg+xml', sizeBytes: 1000 })
    expect(res.status).toBe(400)
  })

  it('413 si sizeBytes supera el máximo', async () => {
    mockBase()
    const res = await req('post', `${BASE}/presign`).send({ name: 'grande.mp4', mimeType: 'video/mp4', sizeBytes: 600 * 1024 * 1024 })
    expect(res.status).toBe(413)
  })

  it('503 STORAGE_NOT_CONFIGURED sin R2', async () => {
    mockBase()
    objectStorage.isConfigured.mockReturnValue(false)
    const res = await req('post', `${BASE}/presign`).send({ name: 'x.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })
    expect(res.status).toBe(503)
    expect(res.body.code).toBe('STORAGE_NOT_CONFIGURED')
  })

  it('413 STORAGE_QUOTA_EXCEEDED con la cuota del workspace llena', async () => {
    mockBase()
    getSettings.mockResolvedValue({ projectFilesMaxMbPerWorkspace: 1 }) // 1 MB
    prisma.projectFile.count.mockResolvedValue(0)
    prisma.projectFile.aggregate.mockResolvedValue({ _sum: { sizeBytes: 1024 * 1024 - 100 } })

    const res = await req('post', `${BASE}/presign`).send({ name: 'x.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })

    expect(res.status).toBe(413)
    expect(res.body.code).toBe('STORAGE_QUOTA_EXCEEDED')
  })

  it('el override puntual del workspace (SuperAdmin) manda por sobre el default global de la plataforma', async () => {
    mockBase()
    // Default global de la plataforma: 1 MB (bloquearía esta subida).
    getSettings.mockResolvedValue({ projectFilesMaxMbPerWorkspace: 1 })
    // Pero ESTE workspace tiene un override de 100 MB (SuperAdmin → Workspaces → Cuotas).
    prisma.workspace.findUnique.mockResolvedValue({
      id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss',
      disabledFeatureKeys: '[]',
      members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true }],
      projectFilesMaxMbOverride: 100,
    })
    prisma.projectFile.count.mockResolvedValue(0)
    prisma.projectFile.aggregate.mockResolvedValue({ _sum: { sizeBytes: 1024 * 1024 - 100 } }) // casi al MB, pero lejos de los 100MB del override
    prisma.projectFile.create.mockResolvedValue(dbItem({ status: 'pending' }))

    const res = await req('post', `${BASE}/presign`).send({ name: 'x.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })

    expect(res.status).toBe(201)
  })
})

describe('POST /files/:fileId/confirm', () => {
  it('confirma un archivo con el tamaño real del HeadObject', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending' }))
    objectStorage.headObject.mockResolvedValue({ size: 2048 })
    objectStorage.getObjectHead.mockResolvedValue(Buffer.from('%PDF-1.4 no es realmente un pdf válido pero no es imagen/video'))
    prisma.projectFile.update.mockResolvedValue(dbItem({ status: 'ready', sizeBytes: 2048 }))

    const res = await req('post', `${BASE}/1/confirm`).send({})

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1 },
      data: expect.objectContaining({ status: 'ready', sizeBytes: 2048, confirmedAt: expect.any(Date) }),
    }))
    expect(prisma.projectFile.update.mock.calls[0][0].data.posterKey).toBeUndefined()
  })

  it('ignora posterFileId: no copia el objectKey de otro archivo', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending' }))
    objectStorage.headObject.mockResolvedValue({ size: 100 })
    objectStorage.getObjectHead.mockResolvedValue(Buffer.from('%PDF-1.4'))
    prisma.projectFile.update.mockResolvedValue(dbItem({ status: 'ready' }))

    const res = await req('post', `${BASE}/1/confirm`).send({ posterFileId: 99 })

    expect(res.status).toBe(200)
    const lookups = prisma.projectFile.findFirst.mock.calls.map(c => c[0].where.id)
    expect(lookups).not.toContain(99)
    expect(prisma.projectFile.update.mock.calls[0][0].data.posterKey).toBeUndefined()
  })

  it('rechaza el confirm si el tamaño real se pasa de la cuota reservada', async () => {
    mockBase()
    getSettings.mockResolvedValue({ projectFilesMaxMbPerWorkspace: 1 })
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending', sizeBytes: 1 }))
    prisma.projectFile.aggregate.mockResolvedValue({ _sum: { sizeBytes: 1 } })
    objectStorage.headObject.mockResolvedValue({ size: 2 * 1024 * 1024 })
    objectStorage.getObjectHead.mockResolvedValue(Buffer.from('%PDF-1.4'))

    const res = await req('post', `${BASE}/1/confirm`).send({})

    expect(res.status).toBe(413)
    expect(res.body.code).toBe('STORAGE_QUOTA_EXCEEDED')
    expect(prisma.projectFile.update).not.toHaveBeenCalled()
    expect(objectStorage.deleteObject).toHaveBeenCalledWith('files/1/xyz.pdf')
  })

  it('409 si ya estaba confirmado', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'ready' }))
    const res = await req('post', `${BASE}/1/confirm`).send({})
    expect(res.status).toBe(409)
  })

  it('400 UPLOAD_NOT_FOUND y limpia la fila si el objeto nunca llegó a R2', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending' }))
    objectStorage.headObject.mockResolvedValue(null)

    const res = await req('post', `${BASE}/1/confirm`).send({})

    expect(res.status).toBe(400)
    expect(res.body.code).toBe('UPLOAD_NOT_FOUND')
    expect(objectStorage.deleteObject).toHaveBeenCalledWith('files/1/xyz.pdf')
    expect(prisma.projectFile.delete).toHaveBeenCalledWith({ where: { id: 1 } })
  })

  it('corrige el mimeType real si el archivo es en verdad una imagen (magic bytes)', async () => {
    mockBase()
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending', mimeType: 'application/octet-stream' }))
    objectStorage.headObject.mockResolvedValue({ size: 100 })
    objectStorage.getObjectHead.mockResolvedValue(PNG)
    prisma.projectFile.update.mockResolvedValue(dbItem({ status: 'ready', mimeType: 'image/png' }))

    const res = await req('post', `${BASE}/1/confirm`).send({})

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mimeType: 'image/png' }),
    }))
  })

  it('corrige el mimeType a application/pdf si el navegador declaró otra cosa (ej. octet-stream)', async () => {
    mockBase()
    const PDF = Buffer.from('%PDF-1.4\n%âãÏÓ\n1 0 obj')
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ status: 'pending', mimeType: 'application/octet-stream' }))
    objectStorage.headObject.mockResolvedValue({ size: 5000 })
    objectStorage.getObjectHead.mockResolvedValue(PDF)
    prisma.projectFile.update.mockResolvedValue(dbItem({ status: 'ready', mimeType: 'application/pdf' }))

    const res = await req('post', `${BASE}/1/confirm`).send({})

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mimeType: 'application/pdf' }),
    }))
  })
})

describe('PATCH /files/:itemId (mover/renombrar)', () => {
  it('renombra un archivo', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 1, type: 'file' }))
    prisma.projectFile.update.mockResolvedValue(dbItem({ id: 1, name: 'nuevo.pdf' }))

    const res = await req('patch', `${BASE}/1`).send({ name: 'nuevo.pdf' })

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1 }, data: { name: 'nuevo.pdf' },
    }))
  })

  it('mueve un archivo a otra carpeta existente', async () => {
    mockBase()
    prisma.projectFile.findFirst
      .mockResolvedValueOnce(dbItem({ id: 1, type: 'file' })) // el item
      .mockResolvedValueOnce(dbItem({ id: 9, type: 'folder' })) // la carpeta destino
    prisma.projectFile.update.mockResolvedValue(dbItem({ id: 1, parentId: 9 }))

    const res = await req('patch', `${BASE}/1`).send({ parentId: 9 })

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({ data: { parentId: 9 } }))
  })

  it('400 al intentar mover una carpeta dentro de sí misma', async () => {
    mockBase()
    prisma.projectFile.findFirst
      .mockResolvedValueOnce(dbItem({ id: 5, type: 'folder' })) // el item
      .mockResolvedValueOnce(dbItem({ id: 5, type: 'folder' })) // "destino" = sí misma

    const res = await req('patch', `${BASE}/5`).send({ parentId: 5 })

    expect(res.status).toBe(400)
    expect(prisma.projectFile.update).not.toHaveBeenCalled()
  })

  it('400 al intentar mover una carpeta dentro de una de sus subcarpetas', async () => {
    mockBase()
    // item=1 (carpeta raíz), destino=2 (subcarpeta de 1: 2.parentId=1)
    prisma.projectFile.findFirst
      .mockResolvedValueOnce(dbItem({ id: 1, type: 'folder' })) // el item a mover
      .mockResolvedValueOnce(dbItem({ id: 2, type: 'folder' })) // la carpeta destino
      .mockResolvedValueOnce({ parentId: 1 }) // nodo intermedio: destino.parentId === item.id

    const res = await req('patch', `${BASE}/1`).send({ parentId: 2 })

    expect(res.status).toBe(400)
    expect(prisma.projectFile.update).not.toHaveBeenCalled()
  })

  it('404 si el ítem no existe', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('patch', `${BASE}/999`).send({ name: 'x' })
    expect(res.status).toBe(404)
  })
})

describe('DELETE /files/:itemId (papelera — soft-delete)', () => {
  it('un archivo: solo marca deletedAt, no toca R2 todavía', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ id: 1, type: 'file' }))
    prisma.projectFile.updateMany.mockResolvedValue({ count: 1 })

    const res = await req('delete', `${BASE}/1`)

    expect(res.status).toBe(200)
    expect(objectStorage.deleteObjects).not.toHaveBeenCalled()
    expect(prisma.projectFile.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data:  { deletedAt: expect.any(Date), deletedById: 1 },
    })
  })

  it('una carpeta con contenido: cascadea deletedAt a todo el subárbol', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ id: 1, type: 'folder' }))
    prisma.projectFile.findMany
      .mockResolvedValueOnce([{ id: 10 }, { id: 11 }]) // 1er nivel bajo la carpeta 1
      .mockResolvedValueOnce([{ id: 12 }]) // 2do nivel bajo 10
      .mockResolvedValueOnce([]) // corta el BFS
    prisma.projectFile.updateMany.mockResolvedValue({ count: 4 })

    const res = await req('delete', `${BASE}/1`)

    expect(res.status).toBe(200)
    expect(prisma.projectFile.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 10, 11, 12] } },
      data:  { deletedAt: expect.any(Date), deletedById: 1 },
    })
  })

  it('404 si el ítem no existe (o ya está en la papelera)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('delete', `${BASE}/999`)
    expect(res.status).toBe(404)
    expect(prisma.projectFile.updateMany).not.toHaveBeenCalled()
  })
})

describe('GET /files/trash + POST /files/:itemId/restore', () => {
  it('lista solo las raíces de cada subárbol borrado', async () => {
    mockBase()
    prisma.projectFile.findMany.mockResolvedValue([
      dbItem({ id: 1, type: 'folder', mimeType: null, deletedBy: { id: 1, name: 'Ana' } }),
    ])

    const res = await req('get', `${BASE}/trash`)

    expect(res.status).toBe(200)
    expect(res.body.items).toHaveLength(1)
    expect(res.body.items[0]).toMatchObject({ id: 1, type: 'folder', deletedBy: { id: 1, name: 'Ana' } })
    expect(prisma.projectFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        deletedAt: { not: null },
        OR: [{ parentId: null }, { parent: { deletedAt: null } }],
      }),
    }))
  })

  it('restaura un archivo suelto', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 1, type: 'file', parentId: null }))
    prisma.projectFile.updateMany.mockResolvedValue({ count: 1 })

    const res = await req('post', `${BASE}/1/restore`)

    expect(res.status).toBe(200)
    expect(prisma.projectFile.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data:  { deletedAt: null, deletedById: null },
    })
    expect(prisma.projectFile.update).not.toHaveBeenCalled() // no cambia de padre
  })

  it('restaura una carpeta: cascadea a sus hijos', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 1, type: 'folder', parentId: null }))
    prisma.projectFile.findMany
      .mockResolvedValueOnce([{ id: 10 }])
      .mockResolvedValueOnce([])
    prisma.projectFile.updateMany.mockResolvedValue({ count: 2 })

    const res = await req('post', `${BASE}/1/restore`)

    expect(res.status).toBe(200)
    expect(prisma.projectFile.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 10] } },
      data:  { deletedAt: null, deletedById: null },
    })
  })

  it('si el padre sigue en la papelera, restaura a la raíz en vez de un huérfano', async () => {
    mockBase()
    prisma.projectFile.findFirst
      .mockResolvedValueOnce(dbItem({ id: 5, type: 'file', parentId: 2 })) // el ítem
      .mockResolvedValueOnce(null) // el padre (2) ya no está vivo (deletedAt: null no matchea)
    prisma.projectFile.updateMany.mockResolvedValue({ count: 1 })
    prisma.projectFile.update.mockResolvedValue(dbItem({ id: 5, parentId: null }))

    const res = await req('post', `${BASE}/5/restore`)

    expect(res.status).toBe(200)
    expect(prisma.projectFile.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { parentId: null } })
  })

  it('404 al restaurar algo que no está en la papelera', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('post', `${BASE}/999/restore`)
    expect(res.status).toBe(404)
  })
})

describe('GET /files/search', () => {
  it('busca por nombre en todo el proyecto e incluye el breadcrumb', async () => {
    mockBase()
    prisma.projectFile.findMany.mockResolvedValue([
      dbItem({ id: 3, name: 'informe final.pdf', parentId: 9 }),
    ])
    prisma.projectFile.findFirst.mockResolvedValueOnce({ id: 9, name: 'Reportes', parentId: null }) // buildPath

    const res = await req('get', `${BASE}/search?q=informe`)

    expect(res.status).toBe(200)
    expect(res.body.items).toHaveLength(1)
    expect(res.body.items[0].name).toBe('informe final.pdf')
    expect(res.body.items[0].path).toEqual([{ id: 9, name: 'Reportes' }])
  })

  it('sin query, devuelve vacío sin pegarle a la DB', async () => {
    mockBase()
    const res = await req('get', `${BASE}/search`)
    expect(res.status).toBe(200)
    expect(res.body.items).toEqual([])
    expect(prisma.projectFile.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /files/:fileId/thumbnail', () => {
  // Magic bytes reales — el endpoint valida la firma, no el nombre ni el
  // Content-Type del multipart.
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(16)])
  const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)])
  const NOT_AN_IMAGE = Buffer.from('%PDF-1.4 esto no es una imagen')

  function postThumb(buf = JPEG, name = 'thumbnail') {
    return req('post', `${BASE}/1/thumbnail`).attach('thumbnail', buf, name)
  }

  beforeEach(() => {
    objectStorage.putObject.mockResolvedValue({ key: 'files/1/thumbs/new.jpg', size: 42 })
    prisma.projectFile.update.mockImplementation(({ data }) =>
      Promise.resolve(dbItem({ mimeType: 'video/mp4', posterKey: data.posterKey })))
  })

  it('guarda el poster de un video y lo devuelve como posterUrl', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'video/mp4', posterKey: null }))

    const res = await postThumb()

    expect(res.status).toBe(200)
    expect(res.body.posterUrl).toBe('https://cdn.example.com/files/1/thumbs/new.jpg')
    expect(prisma.projectFile.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { posterKey: 'files/1/thumbs/new.jpg' },
    }))
    // La miniatura NO es una fila del repositorio: no se crea ningún ProjectFile.
    expect(prisma.projectFile.create).not.toHaveBeenCalled()
  })

  it('acepta WEBP (el formato con el que se reduce una imagen, por el alfa)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'image/png', posterKey: null }))

    const res = await postThumb(WEBP, 'thumb.webp')

    expect(res.status).toBe(200)
    expect(objectStorage.putObject).toHaveBeenCalledWith(expect.any(Buffer), 'image/webp', expect.any(Object))
  })

  it('al reemplazar una miniatura borra el objeto anterior si nadie más lo usa', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'video/mp4', posterKey: 'files/1/thumbs/old.jpg' }))
    prisma.projectFile.findMany.mockResolvedValue([])
    objectStorage.deleteObjects.mockResolvedValue({ deleted: 1 })

    const res = await postThumb()

    expect(res.status).toBe(200)
    expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['files/1/thumbs/old.jpg'])
  })

  it('no borra un posterKey que apunta al archivo de otra fila', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'video/mp4', posterKey: 'files/1/otro-archivo.png' }))
    prisma.projectFile.findMany.mockResolvedValue([{ objectKey: 'files/1/otro-archivo.png', posterKey: null }])
    objectStorage.deleteObjects.mockResolvedValue({ deleted: 0 })

    const res = await postThumb()

    expect(res.status).toBe(200)
    expect(objectStorage.deleteObjects).not.toHaveBeenCalledWith(['files/1/otro-archivo.png'])
  })

  it('no borra el póster que la copia comparte con el asset de Contenido', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'video/mp4', posterKey: 'content/1/poster.jpg' }))
    prisma.projectFile.findMany.mockResolvedValue([])
    prisma.contentAsset.findMany.mockResolvedValue([{ objectKey: 'content/1/v.mp4', posterKey: 'content/1/poster.jpg' }])
    objectStorage.deleteObjects.mockResolvedValue({ deleted: 0 })

    const res = await postThumb()

    expect(res.status).toBe(200)
    expect(objectStorage.deleteObjects).not.toHaveBeenCalledWith(['content/1/poster.jpg'])
  })

  it('rechaza un buffer que no es imagen, aunque venga con nombre .jpg', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'video/mp4' }))

    const res = await postThumb(NOT_AN_IMAGE, 'thumbnail.jpg')

    expect(res.status).toBe(400)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
    expect(prisma.projectFile.update).not.toHaveBeenCalled()
  })

  // El PDF empezó siendo un tipo "sin miniatura" y pasó a tenerla cuando el
  // browser aprendió a rasterizar su primera página con pdf.js. Al endpoint el
  // cambio le resultó invisible —sigue recibiendo un JPEG y validándolo por
  // magic bytes—, lo único que se movió es `canHaveThumbnail`.
  it('acepta miniatura de un PDF (su primera página, rasterizada en el browser)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'application/pdf', posterKey: null }))

    const res = await postThumb()

    expect(res.status).toBe(200)
    expect(objectStorage.putObject).toHaveBeenCalledWith(expect.any(Buffer), 'image/jpeg', expect.any(Object))
  })

  it('rechaza miniatura en un tipo que el browser no puede rasterizar', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ mimeType: 'application/zip' }))

    const res = await postThumb()

    expect(res.status).toBe(400)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
  })

  it('404 si el archivo no está ready / no es del proyecto', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)

    const res = await postThumb()

    expect(res.status).toBe(404)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
  })

  it('400 si no viene el archivo', async () => {
    mockBase()

    const res = await req('post', `${BASE}/1/thumbnail`)

    expect(res.status).toBe(400)
  })
})

describe('GET /files/:fileId/signed-url', () => {
  const SIGNED = 'https://r2.example.com/signed-get-url'

  beforeEach(() => {
    objectStorage.presignGet.mockResolvedValue(SIGNED)
  })

  it('firma una descarga (attachment) con el nombre y el mimeType de la fila', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ objectKey: 'files/1/a.mp4', name: 'clip final.mp4', mimeType: 'video/mp4' }))

    const res = await req('get', `${BASE}/1/signed-url`)

    expect(res.status).toBe(200)
    expect(res.body.url).toBe(SIGNED)
    expect(objectStorage.presignGet).toHaveBeenCalledWith('files/1/a.mp4', expect.objectContaining({
      disposition: 'attachment', filename: 'clip final.mp4', contentType: 'video/mp4',
    }))
    // Nunca proxeamos los bytes por este camino.
    expect(objectStorage.getObjectStream).not.toHaveBeenCalled()
  })

  it('?inline=1 firma inline y con más vida (el <video> revalida en cada Range)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ objectKey: 'files/1/a.mp4', mimeType: 'video/mp4' }))

    const res = await req('get', `${BASE}/1/signed-url?inline=1`)

    expect(res.status).toBe(200)
    const opts = objectStorage.presignGet.mock.calls[0][1]
    expect(opts.disposition).toBe('inline')
    expect(res.body.expiresIn).toBe(3600)
    expect(opts.expiresIn).toBe(3600)
  })

  it('la URL de descarga vive menos que la de preview', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem())

    const res = await req('get', `${BASE}/1/signed-url`)

    expect(res.body.expiresIn).toBe(900)
  })

  it('404 si el archivo no está ready / no es del proyecto', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)

    const res = await req('get', `${BASE}/1/signed-url`)

    expect(res.status).toBe(404)
    expect(objectStorage.presignGet).not.toHaveBeenCalled()
  })

  it('403 si la Nube está deshabilitada en el proyecto', async () => {
    mockBase({ filesEnabled: false })

    const res = await req('get', `${BASE}/1/signed-url`)

    expect(res.status).toBe(403)
    expect(objectStorage.presignGet).not.toHaveBeenCalled()
  })

  it('503 si el storage no está configurado', async () => {
    mockBase()
    objectStorage.isConfigured.mockReturnValue(false)

    const res = await req('get', `${BASE}/1/signed-url`)

    expect(res.status).toBe(503)
    expect(res.body.code).toBe('STORAGE_NOT_CONFIGURED')
  })
})

describe('GET /files/:fileId/download', () => {
  it('proxea los bytes del objeto (no un redirect — la ruta es autenticada)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ objectKey: 'files/1/a.pdf', name: 'informe final.pdf' }))
    const { Readable } = require('stream')
    objectStorage.getObjectStream.mockResolvedValue({
      body: Readable.from([Buffer.from('contenido')]),
      contentType: 'application/pdf',
      contentLength: 9,
    })

    const res = await req('get', `${BASE}/1/download`)

    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['content-disposition']).toContain('attachment')
    expect(res.headers['content-disposition']).toContain('informe final.pdf')
    expect(Buffer.isBuffer(res.body) ? res.body.toString() : res.text).toBe('contenido')
    expect(objectStorage.getObjectStream).toHaveBeenCalledWith('files/1/a.pdf')
  })

  it('usa file.mimeType (validado en confirm) aunque R2 tenga guardado otro Content-Type', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ objectKey: 'files/1/a.pdf', mimeType: 'application/pdf' }))
    const { Readable } = require('stream')
    // R2 quedó con el Content-Type que declaró el navegador al subir (mal, en
    // este caso) — no debe filtrarse a la respuesta.
    objectStorage.getObjectStream.mockResolvedValue({
      body: Readable.from([Buffer.from('%PDF-1.4')]), contentType: 'application/octet-stream', contentLength: 8,
    })

    const res = await req('get', `${BASE}/1/download?inline=1`)

    expect(res.headers['content-type']).toBe('application/pdf')
  })

  it('?inline=1 pide Content-Disposition inline (para <video>/<iframe>)', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(dbItem({ objectKey: 'files/1/a.mp4', name: 'clip.mp4' }))
    const { Readable } = require('stream')
    objectStorage.getObjectStream.mockResolvedValue({
      body: Readable.from([Buffer.from('bytes')]), contentType: 'video/mp4', contentLength: 5,
    })

    const res = await req('get', `${BASE}/1/download?inline=1`)

    expect(res.status).toBe(200)
    expect(res.headers['content-disposition']).toContain('inline')
  })

  it('404 si el archivo no existe o no está ready', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('get', `${BASE}/999/download`)
    expect(res.status).toBe(404)
  })
})

describe('GET /files/:fileId/locate', () => {
  it('devuelve el archivo + breadcrumb de su carpeta contenedora', async () => {
    mockBase()
    prisma.projectFile.findFirst
      .mockResolvedValueOnce(dbItem({ id: 3, parentId: 9, name: 'informe.pdf' })) // el archivo
      .mockResolvedValueOnce({ id: 9, name: 'Reportes', parentId: null }) // buildPath: carpeta 9

    const res = await req('get', `${BASE}/3/locate`)

    expect(res.status).toBe(200)
    expect(res.body.file.name).toBe('informe.pdf')
    expect(res.body.parentId).toBe(9)
    expect(res.body.path).toEqual([{ id: 9, name: 'Reportes' }])
  })

  it('404 si el archivo no existe', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('get', `${BASE}/999/locate`)
    expect(res.status).toBe(404)
  })
})

// Subida del lado del servidor y lectura como texto: la vía de los agentes por
// MCP, que no pueden hacer el PUT presignado ni abrir un archivo en pantalla.
describe('POST /files/direct (agentes vía MCP)', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])

  beforeEach(() => {
    objectStorage.putObject.mockResolvedValue({ key: 'files/1/abc.md', url: 'x', size: 10 })
    prisma.projectFile.create.mockImplementation(({ data }) => Promise.resolve(dbItem({ ...data, id: 77 })))
  })

  it('sube texto a la raíz con el tipo de la extensión', async () => {
    mockBase()
    const res = await req('post', `${BASE}/direct`).send({ name: 'informe.md', content: '# Informe' })

    expect(res.status).toBe(201)
    expect(objectStorage.putObject).toHaveBeenCalledWith(expect.any(Buffer), 'text/markdown', { prefix: 'files/1' })
    expect(prisma.projectFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ready', name: 'informe.md', mimeType: 'text/markdown', parentId: null, sizeBytes: 9 }),
    }))
  })

  it('folderPath crea las carpetas que faltan y sube adentro', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null) // ninguna carpeta existe todavía
    let nextFolderId = 100
    prisma.projectFile.create.mockImplementation(({ data }) => Promise.resolve(
      data.type === 'folder' ? { id: nextFolderId++ } : dbItem({ ...data, id: 77 }),
    ))

    const res = await req('post', `${BASE}/direct`).send({ name: 'seo.md', content: 'x', folderPath: 'Informes/2026' })

    expect(res.status).toBe(201)
    const folderNames = prisma.projectFile.create.mock.calls
      .filter(([arg]) => arg.data.type === 'folder').map(([arg]) => [arg.data.name, arg.data.parentId])
    expect(folderNames).toEqual([['Informes', null], ['2026', 100]])
    expect(prisma.projectFile.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'file', name: 'seo.md', parentId: 101 }),
    }))
  })

  it('404 si parentId no es una carpeta del proyecto, sin subir nada', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('post', `${BASE}/direct`).send({ name: 'a.txt', content: 'x', parentId: 5 })
    expect(res.status).toBe(404)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
  })

  it('400 sin fuente, con más de una, o si el tipo es peligroso', async () => {
    mockBase()
    expect((await req('post', `${BASE}/direct`).send({ name: 'a.txt' })).status).toBe(400)
    expect((await req('post', `${BASE}/direct`).send({ name: 'a.txt', content: 'x', url: 'https://a.com/x' })).status).toBe(400)
    expect((await req('post', `${BASE}/direct`).send({ name: 'p.html', content: '<p>h</p>', mimeType: 'text/html' })).status).toBe(400)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
  })

  it('el tipo sale de los magic bytes, no del nombre', async () => {
    mockBase()
    const res = await req('post', `${BASE}/direct`).send({ name: 'pieza.bin', contentBase64: PNG.toString('base64') })
    expect(res.status).toBe(201)
    expect(objectStorage.putObject).toHaveBeenCalledWith(expect.any(Buffer), 'image/png', expect.anything())
  })

  it('403 si la Nube está deshabilitada para el workspace', async () => {
    mockBase({ filesEnabled: false })
    const res = await req('post', `${BASE}/direct`).send({ name: 'a.txt', content: 'x' })
    expect(res.status).toBe(403)
  })
})

describe('GET /files/:fileId/content', () => {
  const { Readable } = require('stream')
  const streamOf = buf => ({ body: Readable.from([buf]), contentType: null, contentLength: buf.length })

  it('devuelve el contenido de un archivo de texto', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 3, name: 'notas.md', mimeType: 'text/markdown', sizeBytes: 12 }))
    objectStorage.getObjectStream.mockResolvedValue(streamOf(Buffer.from('# Hola\nmundo')))

    const res = await req('get', `${BASE}/3/content`)

    expect(res.status).toBe(200)
    expect(res.body.content).toBe('# Hola\nmundo')
    expect(res.body.format).toBe('text')
    expect(res.body.truncated).toBe(false)
    expect(res.body.charCount).toBe(12)
  })

  it('415 para un tipo que no se puede leer como texto', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 4, name: 'foto.png', mimeType: 'image/png' }))
    const res = await req('get', `${BASE}/4/content`)
    expect(res.status).toBe(415)
    expect(res.body.code).toBe('NOT_TEXT_READABLE')
    expect(objectStorage.getObjectStream).not.toHaveBeenCalled()
  })

  it('422 si no se puede extraer el texto de un PDF', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 5, name: 'roto.pdf', mimeType: 'application/pdf' }))
    objectStorage.getObjectStream.mockResolvedValue(streamOf(Buffer.from('esto no es un pdf')))
    const res = await req('get', `${BASE}/5/content`)
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('EXTRACTION_FAILED')
  })

  it('413 si el archivo es demasiado grande para leerlo', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValueOnce(dbItem({ id: 6, name: 'enorme.csv', mimeType: 'text/csv', sizeBytes: 40 * 1024 * 1024 }))
    const res = await req('get', `${BASE}/6/content`)
    expect(res.status).toBe(413)
  })

  it('404 si el archivo no existe o no está ready', async () => {
    mockBase()
    prisma.projectFile.findFirst.mockResolvedValue(null)
    const res = await req('get', `${BASE}/999/content`)
    expect(res.status).toBe(404)
  })
})
