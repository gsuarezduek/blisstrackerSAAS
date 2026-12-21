jest.mock('../../src/lib/prisma', () => ({
  workspace:          { findUnique: jest.fn() },
  workspaceMember:    { findUnique: jest.fn(), findMany: jest.fn() },
  projectMember:      { findUnique: jest.fn(), findMany: jest.fn() },
  project:            { findFirst: jest.fn(), findUnique: jest.fn() },
  featureFlag:        { findUnique: jest.fn() },
  contentPiece:       { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), groupBy: jest.fn() },
  contentAsset:       { groupBy: jest.fn() },
  contentStatusEvent: { create: jest.fn(), findMany: jest.fn() },
  projectClientPortal:  { findUnique: jest.fn() },
  clientPortalContact:  { findMany: jest.fn() },
  workDay:            { findUnique: jest.fn(), create: jest.fn() },
  task:               { create: jest.fn(), update: jest.fn() },
  taskSession:        { updateMany: jest.fn() },
  notification:       { create: jest.fn() },
  $transaction:       jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 7
const BASE           = `/api/contenido/projects/${PROJECT_ID}/pieces`

function authHeader(userId = 1, role = 'member') {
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

// Workspace + membresía + feature flag habilitado.
function mockBase({ workspaceRole = 'member', flagOn = true } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss',
    disabledFeatureKeys: '[]',
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: workspaceRole, active: true }],
  })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 1, role: workspaceRole, active: true })
  prisma.featureFlag.findUnique.mockResolvedValue({
    key: 'contenido', enabledGlobally: flagOn, enabledWorkspaceIds: '[]',
  })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, timezone: 'America/Argentina/Buenos_Aires' })
  // Gate de proyectos privados (router.param('id', ...) en contenido.routes.js):
  // se consulta antes del controller en toda ruta /projects/:id/*.
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false })
  prisma.workspaceMember.findMany.mockResolvedValue([])
  prisma.projectMember.findMany.mockResolvedValue([])
  // Sin portal de cliente por default — getClientContacts devuelve [] sin pegarle
  // a clientPortalContact.findMany. Los tests que sí necesitan contactos lo pisan.
  prisma.projectClientPortal.findUnique.mockResolvedValue(null)
  prisma.contentAsset.groupBy.mockResolvedValue([])
}

const dbPiece = (over = {}) => ({
  id: 10, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID,
  title: 'Reel de lanzamiento', status: 'idea', types: '["reel"]',
  networks: '["instagram"]', designDetails: null, copy: null, hashtags: null, internalNotes: null,
  scheduledAt: null, scheduledDate: null, publishedAt: null, publishedUrl: null,
  order: 0, ownerId: null,
  submittedAt: null, approvedAt: null, approvedByContactId: null, changesRequestedAt: null,
  createdById: 1, createdAt: new Date(), updatedAt: new Date(),
  owner: null, createdBy: null, tasks: [], approvedBy: null, assets: [],
  _count: { comments: 0 },
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  // $transaction real recibe un array de promesas (los update() ya invocados
  // síncronamente al construir el array); acá alcanza con resolverlo — lo que
  // se verifica en los tests son los argumentos con los que se llamó a cada update.
  prisma.$transaction.mockImplementation(arg => (typeof arg === 'function' ? arg(prisma) : Promise.resolve([])))
})

describe('Contenido — gating del módulo', () => {
  it('403 FEATURE_NOT_ENABLED si el flag está apagado', async () => {
    mockBase({ flagOn: false })
    const res = await req('get', BASE)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('FEATURE_NOT_ENABLED')
  })

  it('401 sin token', async () => {
    mockBase()
    const res = await request(app).get(BASE).set('X-Workspace', WORKSPACE_SLUG)
    expect(res.status).toBe(401)
  })

  it('404 si el proyecto no es de este workspace', async () => {
    mockBase()
    prisma.project.findFirst.mockResolvedValue(null)
    const res = await req('get', BASE)
    expect(res.status).toBe(404)
  })
})

describe('GET /pieces', () => {
  it('lista sin exigir ser miembro del proyecto (lectura abierta)', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null) // no es del equipo
    prisma.contentPiece.count.mockResolvedValue(1)
    prisma.contentPiece.findMany.mockResolvedValue([dbPiece()])

    const res = await req('get', BASE)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.pieces[0].title).toBe('Reel de lanzamiento')
    // networks se deserializa; statusLabel sale del catálogo
    expect(res.body.pieces[0].networks).toEqual(['instagram'])
    expect(res.body.pieces[0].statusLabel).toBe('Idea')
  })

  it('expone clientContacts del portal activo del proyecto (para el selector de Responsable)', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])
    prisma.projectClientPortal.findUnique.mockResolvedValue({ id: 55, active: true })
    prisma.clientPortalContact.findMany.mockResolvedValue([
      { id: 1, name: 'María Cliente', email: 'maria@cliente.com' },
      { id: 2, name: null, email: 'sinnombre@cliente.com' },
    ])

    const res = await req('get', BASE)

    expect(res.status).toBe(200)
    expect(res.body.clientContacts).toEqual([
      { id: 1, name: 'María Cliente' },
      { id: 2, name: 'sinnombre@cliente.com' }, // sin name, cae al email
    ])
    expect(prisma.clientPortalContact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { portalId: 55, active: true },
    }))
  })

  it('clientContacts vacío si el proyecto no tiene portal (o está inactivo)', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])
    prisma.projectClientPortal.findUnique.mockResolvedValue({ id: 55, active: false })

    const res = await req('get', BASE)

    expect(res.body.clientContacts).toEqual([])
    expect(prisma.clientPortalContact.findMany).not.toHaveBeenCalled()
  })

  it('filtra por rango de fechas, estado y red', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?from=2026-08-01&to=2026-08-31&status=aprobado,cambios&network=instagram`)

    const { where } = prisma.contentPiece.findMany.mock.calls[0][0]
    expect(where.scheduledDate).toEqual({ gte: '2026-08-01', lte: '2026-08-31' })
    expect(where.status).toEqual({ in: ['aprobado', 'cambios'] })
    // el match es por la clave entre comillas, para no cruzar redes con nombres contenidos
    expect(where.networks).toEqual({ contains: '"instagram"' })
  })

  it('sin filtro de estado NO esconde las publicadas, solo las archivadas', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?from=2026-08-01&to=2026-08-31`)

    // Una pieza publicada sigue siendo parte de su mes: desaparecer sola de la
    // vista obligaba a ir a buscarla a ?status=publicado, que al ser excluyente
    // no mostraba nada de lo pendiente. El recorte de la vista es el mes.
    const { where } = prisma.contentPiece.findMany.mock.calls[0][0]
    expect(where.status).toEqual({ not: 'archivado' })
  })

  it('status=publicado explícito sigue filtrando solo por ese estado', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?status=publicado`)

    expect(prisma.contentPiece.findMany.mock.calls[0][0].where.status).toEqual({ in: ['publicado'] })
  })

  it('descarta estados inválidos del filtro en vez de romper', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?status=inventado`)

    const { where } = prisma.contentPiece.findMany.mock.calls[0][0]
    expect(where.status).toBeUndefined()
  })

  it('clampea take al máximo permitido', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?take=9999`)

    expect(prisma.contentPiece.findMany.mock.calls[0][0].take).toBe(200)
  })

  it('noDate=1 filtra las piezas sin fecha, ignorando from/to', async () => {
    mockBase()
    prisma.contentPiece.count.mockResolvedValue(0)
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}?noDate=1&from=2026-08-01&to=2026-08-31`)

    const { where } = prisma.contentPiece.findMany.mock.calls[0][0]
    expect(where.scheduledDate).toBeNull()
  })
})

describe('GET /pieces/months', () => {
  it('devuelve los meses (YYYY-MM) con piezas y si hay alguna sin fecha', async () => {
    mockBase()
    prisma.contentPiece.findMany.mockResolvedValue([
      { scheduledDate: '2026-09-05' },
      { scheduledDate: '2026-09-20' },
      { scheduledDate: '2026-07-01' },
      { scheduledDate: null },
    ])

    const res = await req('get', `${BASE}/months`)

    expect(res.status).toBe(200)
    expect(res.body.months).toEqual(['2026-07', '2026-09'])
    expect(res.body.hasUnscheduled).toBe(true)
  })

  it('devuelve el conteo por mes y cuántas no tienen fecha (badges de las pestañas)', async () => {
    mockBase()
    prisma.contentPiece.findMany.mockResolvedValue([
      { scheduledDate: '2026-09-05' },
      { scheduledDate: '2026-09-20' },
      { scheduledDate: '2026-07-01' },
      { scheduledDate: null },
      { scheduledDate: null },
    ])

    const res = await req('get', `${BASE}/months`)

    expect(res.body.counts).toEqual({ '2026-09': 2, '2026-07': 1 })
    expect(res.body.unscheduled).toBe(2)
  })

  it('excluye las archivadas, para no ofrecer una pestaña de mes que abre vacía', async () => {
    mockBase()
    prisma.contentPiece.findMany.mockResolvedValue([])

    await req('get', `${BASE}/months`)

    expect(prisma.contentPiece.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ status: { not: 'archivado' } }),
    )
  })

  it('hasUnscheduled en false si todas las piezas tienen fecha', async () => {
    mockBase()
    prisma.contentPiece.findMany.mockResolvedValue([{ scheduledDate: '2026-09-05' }])

    const res = await req('get', `${BASE}/months`)

    expect(res.body.hasUnscheduled).toBe(false)
  })
})

describe('POST /pieces', () => {
  it('crea una pieza y registra el evento "created"', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.create.mockResolvedValue(dbPiece())
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    const res = await req('post', BASE).send({ title: 'Reel de lanzamiento', types: ['reel'], networks: ['instagram'] })

    expect(res.status).toBe(201)
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'created', toStatus: 'idea' }) })
    )
  })

  it('403 si no es admin ni miembro del proyecto', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('post', BASE).send({ title: 'X' })

    expect(res.status).toBe(403)
    expect(prisma.contentPiece.create).not.toHaveBeenCalled()
  })

  it('permite crear a un miembro del equipo del proyecto', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue({ projectId: PROJECT_ID, userId: 1 })
    prisma.contentPiece.create.mockResolvedValue(dbPiece())
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    const res = await req('post', BASE).send({ title: 'Post' })
    expect(res.status).toBe(201)
  })

  it('400 sin título', async () => {
    mockBase({ workspaceRole: 'admin' })
    const res = await req('post', BASE).send({ types: ['reel'] })
    expect(res.status).toBe(400)
    expect(prisma.contentPiece.create).not.toHaveBeenCalled()
  })

  it('400 con tipo inválido', async () => {
    mockBase({ workspaceRole: 'admin' })
    const res = await req('post', BASE).send({ title: 'X', types: ['tiktok-dance'] })
    expect(res.status).toBe(400)
  })

  it('acepta más de un tipo para la misma pieza (ej. Historia + Post)', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.create.mockResolvedValue(dbPiece())
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    await req('post', BASE).send({ title: 'X', types: ['story', 'post', 'story'] })

    expect(prisma.contentPiece.create.mock.calls[0][0].data.types).toBe('["story","post"]')
  })

  it('descarta redes inválidas y deduplica', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.create.mockResolvedValue(dbPiece())
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    await req('post', BASE).send({ title: 'X', networks: ['instagram', 'myspace', 'instagram'] })

    expect(prisma.contentPiece.create.mock.calls[0][0].data.networks).toBe('["instagram"]')
  })

  it('deriva scheduledDate de scheduledAt en la timezone del proyecto', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.create.mockResolvedValue(dbPiece())
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    // 2026-08-16T02:00Z es todavía el 15 en Buenos Aires (UTC-3)
    await req('post', BASE).send({ title: 'X', scheduledAt: '2026-08-16T02:00:00.000Z' })

    expect(prisma.contentPiece.create.mock.calls[0][0].data.scheduledDate).toBe('2026-08-15')
  })
})

describe('PATCH /pieces/:pid', () => {
  it('actualiza campos y no registra evento si el estado no cambió', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())
    prisma.contentPiece.update.mockResolvedValue(dbPiece({ title: 'Nuevo' }))

    const res = await req('patch', `${BASE}/10`).send({ title: 'Nuevo' })

    expect(res.status).toBe(200)
    expect(prisma.contentStatusEvent.create).not.toHaveBeenCalled()
  })

  it('asignar un contacto del cliente como responsable limpia ownerId', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ ownerId: 5 }))
    prisma.contentPiece.update.mockResolvedValue(dbPiece())

    await req('patch', `${BASE}/10`).send({ ownerContactId: 9, ownerId: null })

    expect(prisma.contentPiece.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ ownerContactId: 9, ownerId: null }) })
    )
  })

  it('asignar a un miembro del equipo limpia ownerContactId', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ ownerContactId: 9 }))
    prisma.contentPiece.update.mockResolvedValue(dbPiece())

    await req('patch', `${BASE}/10`).send({ ownerId: 5, ownerContactId: null })

    expect(prisma.contentPiece.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ ownerId: 5, ownerContactId: null }) })
    )
  })

  it('400 con ownerContactId inválido', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    const res = await req('patch', `${BASE}/10`).send({ ownerContactId: -1 })
    expect(res.status).toBe(400)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('acepta designDetails (HTML del WYSIWYG) por separado de copy', async () => {
    mockBase({ workspaceRole: 'admin' })
    // findFirst se llama dos veces (existing + reload post-update); la segunda debe
    // reflejar los valores nuevos, como haría una DB real.
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce(dbPiece())
      .mockResolvedValueOnce(dbPiece({ designDetails: '<p>usar la tipografía de marca</p>', copy: 'Texto del posteo' }))

    const res = await req('patch', `${BASE}/10`).send({ designDetails: '<p>usar la tipografía de marca</p>', copy: 'Texto del posteo' })

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ designDetails: '<p>usar la tipografía de marca</p>', copy: 'Texto del posteo' }),
      })
    )
    expect(res.body.designDetails).toBe('<p>usar la tipografía de marca</p>')
    expect(res.body.copy).toBe('Texto del posteo')
  })

  it('registra ContentStatusEvent al cambiar de estado', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ status: 'produccion' }))
    prisma.contentPiece.update.mockResolvedValue(dbPiece({ status: 'aprobacion' }))

    const res = await req('patch', `${BASE}/10`).send({ status: 'aprobacion' })

    expect(res.status).toBe(200)
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'status_change', fromStatus: 'produccion', toStatus: 'aprobacion' }),
      })
    )
    // "esperando aprobación" sella submittedAt
    expect(prisma.contentPiece.update.mock.calls[0][0].data.submittedAt).toBeInstanceOf(Date)
  })

  it('400 con estado inválido', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())

    const res = await req('patch', `${BASE}/10`).send({ status: 'casi-listo' })

    expect(res.status).toBe(400)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('404 si la pieza es de otro proyecto', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null)

    const res = await req('patch', `${BASE}/999`).send({ title: 'X' })
    expect(res.status).toBe(404)
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('patch', `${BASE}/10`).send({ title: 'X' })
    expect(res.status).toBe(403)
  })
})

describe('DELETE /pieces/:pid', () => {
  it('manda la pieza a la papelera (soft-delete) en vez de borrarla', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())
    prisma.contentPiece.update.mockResolvedValue(dbPiece())

    const res = await req('delete', `${BASE}/10`)

    expect(res.status).toBe(200)
    expect(res.body.deleted).toBe(true)
    expect(prisma.contentPiece.delete).not.toHaveBeenCalled()
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data:  expect.objectContaining({ deletedAt: expect.any(Date), deletedById: 1 }),
    })
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('delete', `${BASE}/10`)
    expect(res.status).toBe(403)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('404 si la pieza ya está en la papelera (loadPiece la excluye)', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null) // loadPiece filtra deletedAt: null

    const res = await req('delete', `${BASE}/10`)
    expect(res.status).toBe(404)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })
})

describe('GET /pieces/trash', () => {
  it('lista las piezas borradas, más recientes primero, con quién las borró', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findMany.mockResolvedValue([
      dbPiece({ id: 10, deletedAt: new Date('2026-09-05'), deletedBy: { id: 1, name: 'Ana' } }),
    ])

    const res = await req('get', `${BASE}/trash`)

    expect(res.status).toBe(200)
    expect(res.body.pieces).toHaveLength(1)
    expect(res.body.pieces[0]).toMatchObject({ id: 10, statusLabel: 'Idea', deletedBy: { id: 1, name: 'Ana' } })
    expect(prisma.contentPiece.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, deletedAt: { not: null } },
    }))
  })

  it('403 si no puede escribir (mismo criterio que borrar)', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('get', `${BASE}/trash`)
    expect(res.status).toBe(403)
  })
})

describe('POST /pieces/:pid/restore', () => {
  it('saca la pieza de la papelera', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce(dbPiece({ id: 10, deletedAt: new Date() })) // findFirst de restorePiece
      .mockResolvedValueOnce(dbPiece({ id: 10, deletedAt: null }))       // loadPiece del reload

    const res = await req('post', `${BASE}/10/restore`)

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data:  { deletedAt: null, deletedById: null },
    })
  })

  it('404 si la pieza no está en la papelera', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null)

    const res = await req('post', `${BASE}/10/restore`)
    expect(res.status).toBe(404)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('post', `${BASE}/10/restore`)
    expect(res.status).toBe(403)
  })
})

describe('PATCH /pieces/:pid/position', () => {
  it('mueve a otra columna vacía: 1 sola pieza reindexada a order 0 + evento de estado', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, status: 'idea' }))
    prisma.contentPiece.findMany.mockResolvedValue([]) // columna destino vacía

    const res = await req('patch', `${BASE}/10/position`).send({ status: 'produccion', order: 0 })

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).toHaveBeenCalledTimes(1)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data:  expect.objectContaining({ status: 'produccion', order: 0 }),
    })
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'status_change', fromStatus: 'idea', toStatus: 'produccion' }) })
    )
  })

  it('reordena dentro de la misma columna sin loguear evento de estado', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, status: 'idea' }))
    // La pieza que se mueve queda excluida de los siblings (id: { not: 10 })
    prisma.contentPiece.findMany.mockResolvedValue([{ id: 20 }, { id: 21 }])

    const res = await req('patch', `${BASE}/10/position`).send({ status: 'idea', order: 1 })

    expect(res.status).toBe(200)
    // ids = [20, 21] → splice(1, 0, 10) → [20, 10, 21]
    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(1, { where: { id: 20 }, data: { order: 0 } })
    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(2, { where: { id: 10 }, data: { status: 'idea', order: 1 } })
    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(3, { where: { id: 21 }, data: { order: 2 } })
    expect(prisma.contentStatusEvent.create).not.toHaveBeenCalled()
  })

  it('clampea un order negativo a 0 y uno excesivo al final de la columna', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, status: 'idea' }))
    prisma.contentPiece.findMany.mockResolvedValue([{ id: 20 }])

    await req('patch', `${BASE}/10/position`).send({ status: 'idea', order: -5 })
    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(1, { where: { id: 10 }, data: { status: 'idea', order: 0 } })

    jest.clearAllMocks()
    prisma.$transaction.mockResolvedValue([])
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, status: 'idea' }))
    prisma.contentPiece.findMany.mockResolvedValue([{ id: 20 }])

    await req('patch', `${BASE}/10/position`).send({ status: 'idea', order: 999 })
    // ids=[20] → splice(1,0,10) → [20,10] → 10 queda en index 1 (el final)
    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(2, { where: { id: 10 }, data: { status: 'idea', order: 1 } })
  })

  it('sin order en el body, agrega al final de la columna', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, status: 'idea' }))
    prisma.contentPiece.findMany.mockResolvedValue([{ id: 20 }, { id: 21 }])

    await req('patch', `${BASE}/10/position`).send({ status: 'idea' })

    expect(prisma.contentPiece.update).toHaveBeenNthCalledWith(3, { where: { id: 10 }, data: { status: 'idea', order: 2 } })
  })

  it('400 con estado inválido', async () => {
    mockBase({ workspaceRole: 'admin' })
    const res = await req('patch', `${BASE}/10/position`).send({ status: 'volando', order: 0 })
    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('404 si la pieza no es del proyecto', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null)
    const res = await req('patch', `${BASE}/999/position`).send({ status: 'idea', order: 0 })
    expect(res.status).toBe(404)
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    const res = await req('patch', `${BASE}/10/position`).send({ status: 'idea', order: 0 })
    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('PATCH /pieces/:pid/star', () => {
  it('cicla 0 → 1 (verde), chequeando el tope', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce(dbPiece({ id: 10, starred: 0 }))
      .mockResolvedValueOnce(dbPiece({ id: 10, starred: 1 }))
    prisma.contentPiece.count.mockResolvedValue(0)

    const res = await req('patch', `${BASE}/10/star`)

    expect(res.status).toBe(200)
    expect(res.body.starred).toBe(1)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { starred: 1 } })
    expect(prisma.contentPiece.count).toHaveBeenCalledTimes(1)
  })

  it('cicla 1 → 2 → 3 → 0 (vuelve a ninguna) sin chequear el tope', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce(dbPiece({ id: 10, starred: 3 }))
      .mockResolvedValueOnce(dbPiece({ id: 10, starred: 0 }))

    const res = await req('patch', `${BASE}/10/star`)

    expect(res.status).toBe(200)
    expect(res.body.starred).toBe(0)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { starred: 0 } })
    expect(prisma.contentPiece.count).not.toHaveBeenCalled()
  })

  it('409 si ya hay 3 piezas destacadas en el proyecto al pasar de 0 a 1', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, starred: 0 }))
    prisma.contentPiece.count.mockResolvedValue(3)

    const res = await req('patch', `${BASE}/10/star`)

    expect(res.status).toBe(409)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('excluye publicado/archivado del conteo del tope', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, starred: 0 }))
    prisma.contentPiece.count.mockResolvedValue(2)

    const res = await req('patch', `${BASE}/10/star`)

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.count).toHaveBeenCalledWith({
      where: {
        projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, deletedAt: null,
        starred: { gt: 0 },
        status: { in: expect.arrayContaining(['idea', 'produccion']) },
      },
    })
    const statusFilter = prisma.contentPiece.count.mock.calls[0][0].where.status.in
    expect(statusFilter).not.toContain('publicado')
    expect(statusFilter).not.toContain('archivado')
  })

  it('404 si la pieza no es del proyecto', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null)
    const res = await req('patch', `${BASE}/999/star`)
    expect(res.status).toBe(404)
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    const res = await req('patch', `${BASE}/10/star`)
    expect(res.status).toBe(403)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })
})

describe('GET /pieces/:pid/history', () => {
  it('devuelve el timeline de eventos, más antiguo primero', async () => {
    mockBase()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: 10 })
    prisma.contentStatusEvent.findMany.mockResolvedValue([
      { id: 1, action: 'created', fromStatus: null, toStatus: 'idea', actorUserId: 1, actorContactId: null, actorName: 'Ana', comment: null, createdAt: new Date('2026-08-01') },
      { id: 2, action: 'status_change', fromStatus: 'idea', toStatus: 'produccion', actorUserId: 1, actorContactId: null, actorName: 'Ana', comment: null, createdAt: new Date('2026-08-02') },
    ])

    const res = await req('get', `${BASE}/10/history`)

    expect(res.status).toBe(200)
    expect(res.body.events).toHaveLength(2)
    expect(res.body.events[0].action).toBe('created')
    expect(res.body.events[1].toStatus).toBe('produccion')
    expect(prisma.contentStatusEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { pieceId: 10 }, orderBy: { createdAt: 'asc' } })
    )
  })

  it('404 si la pieza no es de este proyecto', async () => {
    mockBase()
    prisma.contentPiece.findFirst.mockResolvedValue(null)
    const res = await req('get', `${BASE}/999/history`)
    expect(res.status).toBe(404)
  })

  it('lectura abierta a cualquier miembro del workspace', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null) // no es del equipo
    prisma.contentPiece.findFirst.mockResolvedValue({ id: 10 })
    prisma.contentStatusEvent.findMany.mockResolvedValue([])

    const res = await req('get', `${BASE}/10/history`)
    expect(res.status).toBe(200)
  })
})

describe('GET /summary', () => {
  it('agrupa por estado y expone cuántas esperan al cliente', async () => {
    mockBase()
    prisma.contentPiece.groupBy.mockResolvedValue([
      { status: 'idea',       _count: { _all: 3 } },
      { status: 'aprobacion', _count: { _all: 2 } },
    ])

    const res = await req('get', `/api/contenido/projects/${PROJECT_ID}/summary`)

    expect(res.status).toBe(200)
    expect(res.body.byStatus).toEqual({ idea: 3, aprobacion: 2 })
    expect(res.body.total).toBe(5)
    expect(res.body.awaitingClient).toBe(2)
  })
})

describe('POST /pieces/:pid/send-to-dashboard', () => {
  const OWNER_ID = 5

  // workspaceMember.findUnique se llama UNA sola vez en este flujo: resolveWorkspace
  // ya trae la membresía del requester embebida en workspace.findUnique (ver
  // middleware/workspace.js:33-37), así que la única llamada real es la del chequeo
  // de "el responsable sigue siendo miembro activo" dentro de sendToDashboard.
  function mockHappyPath(over = {}) {
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: OWNER_ID, tasks: [], ...over }))
    prisma.workspaceMember.findUnique.mockResolvedValue({ active: true })
    prisma.workDay.findUnique.mockResolvedValue({ id: 99 })
    prisma.task.create.mockResolvedValue({ id: 500 })
  }

  it('crea la Task en el dashboard del responsable y la vincula a la pieza (sin tramos previos)', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath()

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.task.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        description: 'Contenido - Reel de lanzamiento', userId: OWNER_ID, projectId: PROJECT_ID, contentPieceId: 10,
      }),
    }))
    // No hay tramo anterior que cerrar — el handoff es puramente crear la Task nueva.
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('notifica al responsable cuando quien envía es otra persona', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath()

    await req('post', `${BASE}/10/send-to-dashboard`)

    expect(prisma.notification.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: OWNER_ID, type: 'TASK_MENTION', contentPieceId: 10 }),
    }))
  })

  it('no se auto-notifica si el responsable es quien envía', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: 1, tasks: [] })) // ownerId === requester (userId 1)
    prisma.workspaceMember.findUnique.mockResolvedValue({ active: true })
    prisma.workDay.findUnique.mockResolvedValue({ id: 99 })
    prisma.task.create.mockResolvedValue({ id: 500 })

    await req('post', `${BASE}/10/send-to-dashboard`)

    expect(prisma.notification.create).not.toHaveBeenCalled()
    // createdById va null: la creó ella misma, no la delegó otra persona
    expect(prisma.task.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ createdById: null }),
    }))
  })

  it('crea el WorkDay del responsable si todavía no tiene uno hoy', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: OWNER_ID, tasks: [] }))
    prisma.workspaceMember.findUnique.mockResolvedValue({ active: true })
    prisma.workDay.findUnique.mockResolvedValue(null)
    prisma.workDay.create.mockResolvedValue({ id: 99 })
    prisma.task.create.mockResolvedValue({ id: 500 })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.workDay.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: OWNER_ID, workspaceId: WORKSPACE_ID }),
    }))
  })

  it('400 si la pieza no tiene responsable', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: null, tasks: [] }))

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Asigná un responsable a la pieza primero')
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  it('400 con mensaje distinto si el responsable es un contacto del cliente (no un User)', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: null, ownerContactId: 9, tasks: [] }))

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/contacto del cliente/)
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  it('409 si hay una tarea EN CURSO vinculada a la pieza (otro responsable la está trabajando)', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({
      id: 10, ownerId: OWNER_ID,
      tasks: [{ id: 123, status: 'IN_PROGRESS', user: { id: 3, name: 'Bruno' } }],
    }))

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/Bruno/)
    expect(prisma.task.create).not.toHaveBeenCalled()
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('si el tramo anterior quedó PENDING (nunca se empezó), se auto-completa y se crea el tramo nuevo', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath({ tasks: [{ id: 111, status: 'PENDING', user: { id: 3, name: 'Bruno' } }] })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.task.update).toHaveBeenCalledWith({
      where: { id: 111 },
      data:  expect.objectContaining({ status: 'COMPLETED' }),
    })
    expect(prisma.taskSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { taskId: 111, endedAt: null },
    }))
    expect(prisma.task.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ contentPieceId: 10, userId: OWNER_ID }),
    }))
  })

  it.each(['PENDING', 'PAUSED', 'BLOCKED', 'IN_PROGRESS'])(
    'reenviar con una tarea %s del MISMO responsable no crea otra ni la completa: 200 + alreadySent',
    async (status) => {
      mockBase({ workspaceRole: 'admin' })
      mockHappyPath({ tasks: [{ id: 111, status, userId: OWNER_ID, user: { id: OWNER_ID, name: 'Sofía' } }] })

      const res = await req('post', `${BASE}/10/send-to-dashboard`)

      expect(res.status).toBe(200)
      expect(res.body.alreadySent).toBe(true)
      expect(prisma.task.create).not.toHaveBeenCalled()
      expect(prisma.task.update).not.toHaveBeenCalled()
      expect(prisma.notification.create).not.toHaveBeenCalled()
    },
  )

  it('con una tarea abierta de OTRA persona sí hace el handoff (cambió el responsable)', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath({ tasks: [{ id: 111, status: 'PENDING', userId: 3, user: { id: 3, name: 'Bruno' } }] })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.task.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 111 } }))
    expect(prisma.task.create).toHaveBeenCalled()
  })

  it('si el tramo anterior del mismo responsable ya se completó, crea uno nuevo (reenviar)', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath({ tasks: [{ id: 111, status: 'COMPLETED', userId: OWNER_ID, user: { id: OWNER_ID, name: 'Sofía' } }] })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.task.create).toHaveBeenCalled()
  })

  it('si el tramo anterior ya estaba COMPLETED, no lo vuelve a tocar', async () => {
    mockBase({ workspaceRole: 'admin' })
    mockHappyPath({ tasks: [{ id: 111, status: 'COMPLETED', user: { id: 3, name: 'Bruno' } }] })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(201)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('400 si el responsable ya no es miembro activo del workspace', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece({ id: 10, ownerId: OWNER_ID, tasks: [] }))
    prisma.workspaceMember.findUnique.mockResolvedValue({ active: false })

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(400)
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  it('403 si no puede escribir', async () => {
    mockBase({ workspaceRole: 'member' })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await req('post', `${BASE}/10/send-to-dashboard`)

    expect(res.status).toBe(403)
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  it('404 si la pieza no existe', async () => {
    mockBase({ workspaceRole: 'admin' })
    prisma.contentPiece.findFirst.mockResolvedValue(null)

    const res = await req('post', `${BASE}/999/send-to-dashboard`)
    expect(res.status).toBe(404)
  })
})
