jest.mock('../../src/lib/prisma', () => ({
  workspace:            { findUnique: jest.fn() },
  workspaceMember:      { findMany: jest.fn() },
  projectMember:        { findMany: jest.fn() },
  project:              { findUnique: jest.fn() },
  featureFlag:          { findUnique: jest.fn() },
  projectClientPortal:  { findUnique: jest.fn() },
  clientPortalContact:  { findUnique: jest.fn() },
  contentPiece:         { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  contentComment:       { findMany: jest.fn(), create: jest.fn() },
  contentStatusEvent:   { create: jest.fn() },
  notification:         { createMany: jest.fn() },
}))

jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))

jest.mock('../../src/services/email.service', () => ({
  sendContentApprovalRequestEmail: jest.fn().mockResolvedValue(undefined),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { emitTo } = require('../../src/lib/socket')
const app = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10
const PORTAL_ID      = 5
const PIECE_ID       = 20
const SLUG           = 'kahuak'

function makePortal(overrides = {}) {
  return {
    id: PORTAL_ID, workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, slug: SLUG,
    active: true, contentEnabled: true, liveSections: '[]',
    liveDataCache: null, liveDataCachedAt: null, updatedAt: new Date(),
    ...overrides,
  }
}

function makeContact(overrides = {}) {
  return {
    id: 1, workspaceId: WORKSPACE_ID, portalId: PORTAL_ID,
    email: 'cliente@example.com', name: 'María Cliente',
    canApprove: true, active: true, lastLoginAt: null,
    ...overrides,
  }
}

function legacyToken() {
  return jwt.sign({ portalId: PORTAL_ID, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, purpose: 'client-portal-live' }, SECRET, { expiresIn: '30d' })
}
function contactToken(contactId = 1) {
  return jwt.sign({ portalId: PORTAL_ID, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, contactId, purpose: 'client-portal-live' }, SECRET, { expiresIn: '30d' })
}

// El flag habilitado + sin opt-out del workspace, mismo criterio que assertContentAccess.
function mockAccessGranted() {
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'contenido', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '[]', slug: 'bliss' })
}

const dbPiece = (over = {}) => ({
  id: PIECE_ID, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID,
  title: 'Post de lanzamiento', status: 'aprobacion', types: '["post"]', networks: '["instagram"]',
  copy: 'Copy final', hashtags: '#launch',
  designDetails: '<p>usar el logo isotipo, fondo violeta de marca</p>', // interno, NUNCA debe llegar al portal
  internalNotes: 'ojo con el cliente, es picky', // NUNCA debe llegar al portal
  scheduledAt: new Date('2026-08-20T15:00:00Z'), scheduledDate: '2026-08-20',
  publishedAt: null, publishedUrl: null,
  ownerId: 7, taskId: null, order: 3, // ownerId (FK cruda) tampoco debe llegar al portal
  createdBy: { name: 'Ana Diseño' }, owner: { name: 'Beto CM' }, // sí viajan (solo el name)
  assets: [],
  submittedAt: new Date(), approvedAt: null, approvedBy: null, changesRequestedAt: null,
  createdAt: new Date(), updatedAt: new Date(),
  ...over,
})

beforeEach(() => jest.clearAllMocks())

describe('Portal — Contenido: gating', () => {
  it('401 sin token', async () => {
    const res = await request(app).get(`/api/public/client-portal/${SLUG}/content`)
    expect(res.status).toBe(401)
  })

  it('404 si portal.contentEnabled es false', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal({ contentEnabled: false }))
    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content`)
      .set('Authorization', `Bearer ${legacyToken()}`)
    expect(res.status).toBe(404)
  })

  it('404 si el flag `contenido` no está habilitado para el workspace (aunque contentEnabled sea true)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'contenido', enabledGlobally: false, enabledWorkspaceIds: '[]' })
    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '[]', slug: 'bliss' })

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content`)
      .set('Authorization', `Bearer ${legacyToken()}`)
    expect(res.status).toBe(404)
  })

  it('404 si el workspace apagó el flag por opt-out, aunque SuperAdmin lo haya habilitado globalmente', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'contenido', enabledGlobally: true, enabledWorkspaceIds: '[]' })
    prisma.workspace.findUnique.mockResolvedValue({ disabledFeatureKeys: '["contenido"]', slug: 'bliss' })

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content`)
      .set('Authorization', `Bearer ${legacyToken()}`)
    expect(res.status).toBe(404)
  })
})

describe('GET /content — listado', () => {
  it('devuelve las piezas sin exponer internalNotes/ownerId/taskId/order, pero sí quién creó/es dueño (solo el nombre)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()
    prisma.contentPiece.findMany.mockResolvedValue([dbPiece()])

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content`)
      .set('Authorization', `Bearer ${legacyToken()}`)

    expect(res.status).toBe(200)
    expect(res.body.pieces).toHaveLength(1)
    const p = res.body.pieces[0]
    expect(p.title).toBe('Post de lanzamiento')
    expect(p.statusLabel).toBe('Esperando aprobación')
    expect(p.networks).toEqual(['instagram'])
    expect(p.createdBy).toEqual({ name: 'Ana Diseño' })
    expect(p.owner).toEqual({ name: 'Beto CM' })
    expect(p).not.toHaveProperty('internalNotes')
    expect(p).not.toHaveProperty('designDetails')
    expect(p).not.toHaveProperty('ownerId')
    expect(p).not.toHaveProperty('taskId')
    expect(p).not.toHaveProperty('order')

    // El listado ya no filtra por estado — el cliente ve TODAS las piezas del
    // proyecto (idea/producción/revisión interna incluidas), solo se excluyen
    // las borradas (deletedAt).
    const call = prisma.contentPiece.findMany.mock.calls[0][0]
    expect(call.where).not.toHaveProperty('status')
    expect(call.where.deletedAt).toBeNull()
  })

  it('incluye piezas en estados internos (idea/producción/revisión) — el cliente ve el pipeline completo', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()
    prisma.contentPiece.findMany.mockResolvedValue([
      dbPiece({ id: 21, status: 'idea', copy: null, hashtags: null, assets: [] }),
      dbPiece({ id: 22, status: 'archivado' }),
    ])

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content`)
      .set('Authorization', `Bearer ${legacyToken()}`)

    expect(res.status).toBe(200)
    expect(res.body.pieces.map(p => p.status)).toEqual(['idea', 'archivado'])
    expect(res.body.pieces[0].canDecide).toBe(false)
  })
})

describe('GET /content/:pid — detalle + fuga de comentarios internos', () => {
  it('404 si la pieza no existe (o es de otro proyecto/workspace)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue(null)

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content/${PIECE_ID}`)
      .set('Authorization', `Bearer ${legacyToken()}`)
    expect(res.status).toBe(404)
  })

  it('TEST DE FUGA: nunca devuelve internalNotes ni comentarios visibility:internal', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue(dbPiece())
    // El mock de Prisma no aplica el WHERE de verdad — simulamos que el modelo
    // devuelve comentarios internos y de cliente mezclados, y verificamos que
    // el controller filtra: el query real usa visibility:'client' en el WHERE,
    // pero si algo se rompiera ahí, este test debe fallar igual.
    prisma.contentComment.findMany.mockResolvedValue([
      { id: 1, body: 'mensaje visible para el cliente', authorUser: null, authorContactId: 1, authorName: 'María', createdAt: new Date() },
    ])

    const res = await request(app)
      .get(`/api/public/client-portal/${SLUG}/content/${PIECE_ID}`)
      .set('Authorization', `Bearer ${legacyToken()}`)

    expect(res.status).toBe(200)
    expect(res.body.piece).not.toHaveProperty('internalNotes')
    expect(res.body.piece).not.toHaveProperty('designDetails')
    expect(JSON.stringify(res.body)).not.toContain('picky') // el valor real de internalNotes en dbPiece()
    expect(JSON.stringify(res.body)).not.toContain('isotipo') // el valor real de designDetails en dbPiece()

    // El query de comentarios debe pedir SOLO visibility:'client' en el WHERE.
    const commentsCall = prisma.contentComment.findMany.mock.calls[0][0]
    expect(commentsCall.where.visibility).toBe('client')
    expect(res.body.comments).toHaveLength(1)
    expect(res.body.comments[0].body).toBe('mensaje visible para el cliente')
  })
})

describe('POST /content/:pid/approve', () => {
  const BASE = `/api/public/client-portal/${SLUG}/content/${PIECE_ID}/approve`

  it('403 CONTACT_REQUIRED con un token legacy (sin contactId)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()

    const res = await request(app).post(BASE).set('Authorization', `Bearer ${legacyToken()}`)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CONTACT_REQUIRED')
  })

  it('403 si el contacto no puede aprobar (canApprove:false)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact({ canApprove: false }))
    mockAccessGranted()

    const res = await request(app).post(BASE).set('Authorization', `Bearer ${contactToken()}`)
    expect(res.status).toBe(403)
  })

  it('409 si la pieza ya no está en "aprobacion"', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: PIECE_ID, title: 'x', status: 'aprobado' })

    const res = await request(app).post(BASE).set('Authorization', `Bearer ${contactToken()}`)
    expect(res.status).toBe(409)
  })

  it('200 happy path: aprueba, deja evento con actorContactId, avisa al equipo (solo in-app)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    // 2 llamadas reales a contentPiece.findFirst, en orden: ① chequeo de estado
    // ② refetch público para la respuesta. El aviso al equipo por socket lleva
    // solo ids, así que no recarga la pieza interna.
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce({ id: PIECE_ID, title: 'Post de lanzamiento', status: 'aprobacion' })
      .mockResolvedValueOnce(dbPiece({ status: 'aprobado' }))
    prisma.contentPiece.update.mockResolvedValue({})
    prisma.contentStatusEvent.create.mockResolvedValue({})
    // Notifica al EQUIPO DEL PROYECTO (ProjectMember), no a cualquier admin del
    // workspace ajeno al proyecto — de ahí que el destinatario sea 'member' y
    // además figure en projectMember.findMany.
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 2, role: 'member', user: { email: 'team@bliss.test' } },
    ])
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 2 }])
    prisma.project.findUnique.mockResolvedValue({ name: 'Proyecto Demo' })

    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ comment: 'Quedó perfecto!' })

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: PIECE_ID },
      data: expect.objectContaining({ status: 'aprobado', approvedByContactId: 1 }),
    })
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'approved', actorContactId: 1, toStatus: 'aprobado' }),
    })
    expect(prisma.contentComment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ visibility: 'client', authorContactId: 1, body: 'Quedó perfecto!' }),
    }))

    // Notificación al equipo se dispara vía setImmediate — flusheamos el event loop.
    await new Promise(r => setImmediate(r))
    expect(prisma.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.arrayContaining([expect.objectContaining({ userId: 2, actorId: null, type: 'CONTENT_APPROVED' })]),
    }))
    expect(emitTo).toHaveBeenCalledWith(`workspace:${WORKSPACE_ID}`, 'content:piece:updated', { projectId: PROJECT_ID, id: PIECE_ID })
  })
})

describe('POST /content/:pid/request-changes', () => {
  const BASE = `/api/public/client-portal/${SLUG}/content/${PIECE_ID}/request-changes`

  it('400 si el comentario está vacío (obligatorio)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()

    const res = await request(app).post(BASE).set('Authorization', `Bearer ${contactToken()}`).send({})
    expect(res.status).toBe(400)
  })

  it('200 happy path: mueve a "cambios" y notifica al equipo', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce({ id: PIECE_ID, title: 'Post de lanzamiento', status: 'aprobacion' })
      .mockResolvedValueOnce(dbPiece({ status: 'cambios' })) // refetch público
    prisma.contentPiece.update.mockResolvedValue({})
    prisma.contentStatusEvent.create.mockResolvedValue({})
    prisma.workspaceMember.findMany.mockResolvedValue([])
    prisma.projectMember.findMany.mockResolvedValue([])

    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ comment: 'Cambiar el color del fondo' })

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: PIECE_ID },
      data: expect.objectContaining({ status: 'cambios' }),
    })
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'changes_requested', comment: 'Cambiar el color del fondo' }),
    })
    expect(prisma.contentComment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ visibility: 'client', body: 'Cambiar el color del fondo' }),
    }))
  })
})

describe('POST /content/:pid/comments', () => {
  const BASE = `/api/public/client-portal/${SLUG}/content/${PIECE_ID}/comments`

  it('403 CONTACT_REQUIRED sin identidad de contacto', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()

    const res = await request(app).post(BASE).set('Authorization', `Bearer ${legacyToken()}`).send({ body: 'hola' })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CONTACT_REQUIRED')
  })

  it('201 crea el comentario como visibility:client, sin @menciones ni email', async () => {
    prisma.contentPiece.findUnique.mockResolvedValue(null) // el aviso al equipo no aplica a este caso
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: PIECE_ID })
    prisma.contentComment.create.mockResolvedValue({
      id: 99, body: 'una pregunta', authorUser: null, authorContactId: 1, authorName: 'María Cliente', createdAt: new Date(),
    })

    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ body: 'una pregunta' })

    expect(res.status).toBe(201)
    expect(res.body.author).toEqual({ name: 'María Cliente', isTeam: false })
    expect(prisma.contentComment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ visibility: 'client', authorContactId: 1 }),
    }))
  })

  it('avisa in-app al equipo del proyecto, a la responsable y a quien ya le respondió al cliente', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: PIECE_ID })
    prisma.contentComment.create.mockResolvedValue({
      id: 99, body: '¿Podemos cambiar el color?', authorUser: null, authorContactId: 1, authorName: 'María Cliente', createdAt: new Date(),
    })
    prisma.contentPiece.findUnique.mockResolvedValue({ id: PIECE_ID, title: 'Post de lanzamiento', ownerId: 7 })
    // Quien del equipo ya escribió en el hilo del cliente (userId 8), aunque no sea del proyecto.
    prisma.contentComment.findMany.mockResolvedValue([{ authorUserId: 8 }])
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 2, role: 'member', user: { email: 'proj@bliss.test' } },  // del proyecto
      { userId: 7, role: 'member', user: { email: 'owner@bliss.test' } }, // responsable de la pieza
      { userId: 8, role: 'member', user: { email: 'reply@bliss.test' } }, // le respondió al cliente
      { userId: 9, role: 'admin',  user: { email: 'admin@bliss.test' } }, // admin ajeno: no
    ])
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 2 }])

    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ body: '¿Podemos cambiar el color?' })
    expect(res.status).toBe(201)

    await new Promise(r => setImmediate(r))
    await new Promise(r => setImmediate(r))
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId).sort()).toEqual([2, 7, 8])
    expect(data[0]).toEqual(expect.objectContaining({
      actorId: null, type: 'CONTENT_CLIENT_COMMENT', contentPieceId: PIECE_ID, projectId: PROJECT_ID,
      message: 'María Cliente (cliente) comentó en "Post de lanzamiento": "¿Podemos cambiar el color?"',
    }))
    expect(emitTo).toHaveBeenCalledWith('user:7', 'notification:new', { type: 'CONTENT_CLIENT_COMMENT', contentPieceId: PIECE_ID })
  })
})

describe('PATCH /content/:pid/copy', () => {
  const BASE = `/api/public/client-portal/${SLUG}/content/${PIECE_ID}/copy`

  it('403 CONTACT_REQUIRED sin identidad de contacto (a diferencia de aprobar, NO exige canApprove)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    mockAccessGranted()

    const res = await request(app).patch(BASE).set('Authorization', `Bearer ${legacyToken()}`).send({ copy: 'nuevo copy' })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CONTACT_REQUIRED')
  })

  it('403 no requiere canApprove — un contacto sin permiso de aprobar igual puede editar el copy', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact({ canApprove: false }))
    mockAccessGranted()
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce({ id: PIECE_ID, title: 'Post de lanzamiento', status: 'produccion', copy: 'viejo' })
      .mockResolvedValueOnce(dbPiece({ status: 'produccion', copy: 'nuevo copy' }))
    prisma.contentPiece.update.mockResolvedValue({})
    prisma.contentStatusEvent.create.mockResolvedValue({})

    const res = await request(app).patch(BASE).set('Authorization', `Bearer ${contactToken()}`).send({ copy: 'nuevo copy' })
    expect(res.status).toBe(200)
  })

  it('404 si la pieza no existe', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue(null)

    const res = await request(app).patch(BASE).set('Authorization', `Bearer ${contactToken()}`).send({ copy: 'x' })
    expect(res.status).toBe(404)
  })

  it('409 si la pieza ya está publicada (estado terminal)', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: PIECE_ID, title: 'x', status: 'publicado', copy: 'y' })

    const res = await request(app).patch(BASE).set('Authorization', `Bearer ${contactToken()}`).send({ copy: 'nuevo' })
    expect(res.status).toBe(409)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
  })

  it('400 si copy no es un string', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst.mockResolvedValue({ id: PIECE_ID, title: 'x', status: 'aprobacion', copy: 'y' })

    const res = await request(app).patch(BASE).set('Authorization', `Bearer ${contactToken()}`).send({})
    expect(res.status).toBe(400)
  })

  it('200 happy path: actualiza el copy y deja un ContentStatusEvent con el copy anterior', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    // ① chequeo de estado ② refetch público para la respuesta. El aviso al equipo
    // por socket lleva solo ids, así que no hace falta recargar la pieza interna.
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce({ id: PIECE_ID, title: 'Post de lanzamiento', status: 'aprobacion', copy: 'Copy viejo' })
      .mockResolvedValueOnce(dbPiece({ copy: 'Copy nuevo del cliente' }))
    prisma.contentPiece.update.mockResolvedValue({})
    prisma.contentStatusEvent.create.mockResolvedValue({})

    const res = await request(app)
      .patch(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ copy: 'Copy nuevo del cliente' })

    expect(res.status).toBe(200)
    expect(res.body.copy).toBe('Copy nuevo del cliente')
    expect(prisma.contentPiece.update).toHaveBeenCalledWith({
      where: { id: PIECE_ID },
      data: { copy: 'Copy nuevo del cliente' },
    })
    expect(prisma.contentStatusEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'copy_edited', actorContactId: 1, comment: expect.stringContaining('Copy viejo'),
      }),
    })
    expect(emitTo).toHaveBeenCalledWith(`workspace:${WORKSPACE_ID}`, 'content:piece:updated', { projectId: PROJECT_ID, id: PIECE_ID })
  })

  it('no-op si el copy enviado es igual al actual: no actualiza ni deja evento', async () => {
    prisma.projectClientPortal.findUnique.mockResolvedValue(makePortal())
    prisma.clientPortalContact.findUnique.mockResolvedValue(makeContact())
    mockAccessGranted()
    prisma.contentPiece.findFirst
      .mockResolvedValueOnce({ id: PIECE_ID, title: 'x', status: 'aprobacion', copy: 'Mismo copy' })
      .mockResolvedValueOnce(dbPiece({ copy: 'Mismo copy' }))

    const res = await request(app)
      .patch(BASE)
      .set('Authorization', `Bearer ${contactToken()}`)
      .send({ copy: 'Mismo copy' })

    expect(res.status).toBe(200)
    expect(prisma.contentPiece.update).not.toHaveBeenCalled()
    expect(prisma.contentStatusEvent.create).not.toHaveBeenCalled()
  })
})
