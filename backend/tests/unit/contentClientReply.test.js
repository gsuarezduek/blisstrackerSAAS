jest.mock('../../src/lib/prisma', () => ({
  contentComment:      { findMany: jest.fn(), updateMany: jest.fn() },
  contentStatusEvent:  { findMany: jest.fn() },
  contentPiece:        { findUnique: jest.fn() },
  projectClientPortal: { findUnique: jest.fn() },
  clientPortalContact: { findMany: jest.fn() },
  project:             { findUnique: jest.fn() },
  workspace:           { findUnique: jest.fn() },
}))

jest.mock('../../src/services/email.service', () => ({
  sendContentClientReplyEmail: jest.fn().mockResolvedValue(undefined),
}))

const jwt    = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const { sendContentClientReplyEmail } = require('../../src/services/email.service')
const { dispatchClientReplies, QUIET_MS, MAX_WAIT_MS } = require('../../src/services/contentClientReply.service')

const NOW = new Date('2026-12-20T15:00:00Z')
const ago = (ms) => new Date(NOW.getTime() - ms)
const MIN = 60 * 1000

const reply = (over = {}) => ({
  id: 1, pieceId: 10, body: 'Ya lo corregimos', authorName: 'Ana', createdAt: ago(5 * MIN),
  authorUser: { name: 'Ana' }, ...over,
})

// La cola pendiente: el primer findMany del dispatcher. Los siguientes son los
// participantes del hilo (lib/contentClientRecipients.js).
function mockPending(comments, participants = []) {
  prisma.contentComment.findMany.mockImplementation(({ where }) => Promise.resolve(
    where.clientNotifiedAt === null ? comments : participants,
  ))
}

beforeEach(() => {
  Object.values(prisma).forEach(model => Object.values(model).forEach(fn => fn.mockReset?.()))
  sendContentClientReplyEmail.mockClear()
  prisma.contentComment.updateMany.mockImplementation(({ where }) => Promise.resolve({ count: where.id.in.length }))
  prisma.contentStatusEvent.findMany.mockResolvedValue([])
  prisma.contentPiece.findUnique.mockResolvedValue({ id: 10, title: 'Reel de lanzamiento', projectId: 7, workspaceId: 1, deletedAt: null })
  prisma.projectClientPortal.findUnique.mockResolvedValue({ id: 3, slug: 'acme', active: true, contentEnabled: true })
  prisma.clientPortalContact.findMany.mockResolvedValue([
    { id: 5, email: 'maria@cliente.com', name: 'María' },
    { id: 6, email: 'juan@cliente.com',  name: 'Juan' },
  ])
  prisma.project.findUnique.mockResolvedValue({ name: 'Acme' })
  prisma.workspace.findUnique.mockResolvedValue({ slug: 'bliss', name: 'Bliss', companyName: 'Bliss Marketing' })
})

describe('dispatchClientReplies', () => {
  it('sin pendientes no hace nada más que la consulta de la cola', async () => {
    mockPending([])
    expect(await dispatchClientReplies(NOW)).toEqual({ sent: 0 })
    expect(prisma.contentComment.updateMany).not.toHaveBeenCalled()
    expect(sendContentClientReplyEmail).not.toHaveBeenCalled()
  })

  it('la cola son solo respuestas del equipo al cliente todavía no avisadas', async () => {
    mockPending([])
    await dispatchClientReplies(NOW)
    expect(prisma.contentComment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { visibility: 'client', authorUserId: { not: null }, clientNotifiedAt: null },
    }))
  })

  it('espera mientras el equipo sigue escribiendo (último mensaje hace menos de QUIET_MS)', async () => {
    mockPending([reply({ id: 1, createdAt: ago(QUIET_MS + MIN) }), reply({ id: 2, createdAt: ago(MIN) })])
    await dispatchClientReplies(NOW)
    expect(prisma.contentComment.updateMany).not.toHaveBeenCalled()
    expect(sendContentClientReplyEmail).not.toHaveBeenCalled()
  })

  it('pasado el silencio manda UN email por contacto con todos los mensajes juntos', async () => {
    mockPending([
      reply({ id: 1, body: 'Ya lo corregimos', createdAt: ago(6 * MIN) }),
      reply({ id: 2, body: 'Te subimos la versión nueva', authorUser: { name: 'Beto' }, createdAt: ago(QUIET_MS + MIN) }),
    ])
    const { sent } = await dispatchClientReplies(NOW)

    expect(sent).toBe(2)
    expect(prisma.contentComment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] }, clientNotifiedAt: null },
      data:  { clientNotifiedAt: NOW },
    })
    expect(sendContentClientReplyEmail).toHaveBeenCalledTimes(2)
    const [email, payload, workspaceId] = sendContentClientReplyEmail.mock.calls[0]
    expect(email).toBe('maria@cliente.com')
    expect(workspaceId).toBe(1)
    expect(payload).toEqual(expect.objectContaining({
      projectName: 'Acme', pieceTitle: 'Reel de lanzamiento', workspaceName: 'Bliss Marketing',
      messages: [{ author: 'Ana', body: 'Ya lo corregimos' }, { author: 'Beto', body: 'Te subimos la versión nueva' }],
    }))
  })

  it('el link es personal: abre la pieza con acceso directo del contacto', async () => {
    mockPending([reply()])
    await dispatchClientReplies(NOW)

    const urls = sendContentClientReplyEmail.mock.calls.map(c => new URL(c[1].portalUrl))
    expect(urls[0].origin + urls[0].pathname).toBe('https://bliss.blisstracker.app/report/acme')
    expect(urls[0].searchParams.get('tab')).toBe('contenido')
    expect(urls[0].searchParams.get('piece')).toBe('10')
    const tokens = urls.map(u => jwt.verify(u.searchParams.get('mt'), process.env.JWT_SECRET))
    expect(tokens.map(t => t.contactId)).toEqual([5, 6])
    expect(tokens[0]).toEqual(expect.objectContaining({ purpose: 'client-portal-magic', portalId: 3 }))
  })

  it('alguien escribiendo sin parar no demora el aviso más de MAX_WAIT_MS', async () => {
    mockPending([reply({ id: 1, createdAt: ago(MAX_WAIT_MS) }), reply({ id: 2, createdAt: ago(10 * 1000) })])
    await dispatchClientReplies(NOW)
    expect(sendContentClientReplyEmail).toHaveBeenCalled()
  })

  it('si un contacto ya participó del hilo, solo le llega a ese', async () => {
    mockPending([reply()], [{ authorContactId: 6 }])
    await dispatchClientReplies(NOW)
    expect(sendContentClientReplyEmail.mock.calls.map(c => c[0])).toEqual(['juan@cliente.com'])
  })

  it('cada pieza se agrupa por separado', async () => {
    mockPending([
      reply({ id: 1, pieceId: 10, createdAt: ago(10 * MIN) }),
      reply({ id: 2, pieceId: 11, createdAt: ago(MIN) }), // la 11 sigue en conversación
    ])
    await dispatchClientReplies(NOW)
    expect(prisma.contentComment.updateMany).toHaveBeenCalledTimes(1)
    expect(prisma.contentComment.updateMany.mock.calls[0][0].where.id.in).toEqual([1])
  })

  it('no reenvía si otro proceso ya las había reclamado', async () => {
    mockPending([reply()])
    prisma.contentComment.updateMany.mockResolvedValue({ count: 0 })
    await dispatchClientReplies(NOW)
    expect(sendContentClientReplyEmail).not.toHaveBeenCalled()
  })

  it('pieza en la papelera o portal apagado: las marca avisadas y no manda nada', async () => {
    mockPending([reply()])
    prisma.contentPiece.findUnique.mockResolvedValue({ id: 10, title: 'x', projectId: 7, workspaceId: 1, deletedAt: new Date() })
    await dispatchClientReplies(NOW)
    expect(prisma.contentComment.updateMany).toHaveBeenCalled()
    expect(sendContentClientReplyEmail).not.toHaveBeenCalled()

    mockPending([reply()])
    prisma.contentPiece.findUnique.mockResolvedValue({ id: 10, title: 'x', projectId: 7, workspaceId: 1, deletedAt: null })
    prisma.projectClientPortal.findUnique.mockResolvedValue({ id: 3, slug: 'acme', active: true, contentEnabled: false })
    await dispatchClientReplies(NOW)
    expect(sendContentClientReplyEmail).not.toHaveBeenCalled()
  })

  it('un error en una pieza no frena a las demás', async () => {
    mockPending([reply({ id: 1, pieceId: 10 }), reply({ id: 2, pieceId: 11 })])
    prisma.contentPiece.findUnique
      .mockRejectedValueOnce(new Error('db caída'))
      .mockResolvedValueOnce({ id: 11, title: 'Otra', projectId: 7, workspaceId: 1, deletedAt: null })
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const { sent } = await dispatchClientReplies(NOW)
    spy.mockRestore()
    expect(sent).toBe(2)
  })
})
