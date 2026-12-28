// PDF final de una propuesta (Ventas): cargarlo, reemplazarlo, quitarlo y qué ve el cliente.
jest.mock('../../src/lib/prisma', () => ({
  workspace: { findUnique: jest.fn() },
  featureFlag: { findUnique: jest.fn() },
  lead: { findFirst: jest.fn(), delete: jest.fn() },
  proposal: { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), count: jest.fn() },
  leadActivity: { create: jest.fn() },
}))
jest.mock('../../src/services/objectStorage.service', () => ({
  isConfigured: jest.fn(), putObject: jest.fn(), deleteObject: jest.fn(), deleteObjects: jest.fn(), presignGet: jest.fn(),
}))

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const storage = require('../../src/services/objectStorage.service')
const app = require('../../src/app')

const PDF = Buffer.from('%PDF-1.7 contenido')
const PLANS = [{ label: 'Completo', price: 900, currency: 'USD', plusIva: true, services: [{ name: 'SEO', description: null }] }]
const token = `Bearer ${jwt.sign({ userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'T', email: 't@x.ar' }, process.env.JWT_SECRET)}`
const req = (method, url) => request(app)[method](`/api/ventas/leads/1${url}`).set('X-Workspace', 'bliss').set('Authorization', token)
const eventTypes = () => prisma.leadActivity.create.mock.calls.map(c => c[0].data.type)

beforeEach(() => {
  jest.resetAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({
    id: 1, slug: 'bliss', status: 'active', name: 'Bliss', moduleAccess: {}, disabledFeatureKeys: '[]', logoData: null, brandColors: '[]', salesSignatures: [],
    members: [{ workspaceId: 1, userId: 1, role: 'admin', teamRole: null, active: true }],
  })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'ventas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.lead.findFirst.mockResolvedValue({ id: 1 })
  prisma.proposal.create.mockResolvedValue({ id: 9 })
  prisma.proposal.update.mockResolvedValue({ id: 5 })
  storage.isConfigured.mockReturnValue(true)
  storage.putObject.mockResolvedValue({ key: 'proposals/1/nuevo.pdf' })
  storage.presignGet.mockResolvedValue('https://r2/firmada')
})

describe('PUT /proposals/:pid/pdf', () => {
  it('carga el PDF, confirma y actualiza planes y servicios', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2, pdfKey: null, doc: {} })
    const res = await req('put', '/proposals/5/pdf').field('plans', JSON.stringify(PLANS)).attach('file', PDF, 'Propuesta diseño.pdf')

    expect(res.status).toBe(200)
    expect(storage.putObject).toHaveBeenCalledWith(expect.any(Buffer), 'application/pdf', { prefix: 'proposals/1' })
    const { data, omit } = prisma.proposal.update.mock.calls[0][0]
    expect(data).toMatchObject({ pdfKey: 'proposals/1/nuevo.pdf', pdfName: 'Propuesta diseño.pdf', pdfUploadedById: 1, status: 'confirmed', plans: PLANS, services: ['SEO'] })
    expect(omit).toEqual({ pdfKey: true })
    expect(storage.deleteObject).not.toHaveBeenCalled()
    expect(eventTypes()).toEqual(['proposal_pdf_uploaded'])
  })

  it('al reemplazar borra el PDF anterior y, sin planes, deja los guardados', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2, pdfKey: 'proposals/1/viejo.pdf' })
    await req('put', '/proposals/5/pdf').attach('file', PDF, 'p.pdf')
    expect(prisma.proposal.update.mock.calls[0][0].data).not.toHaveProperty('plans')
    expect(storage.deleteObject).toHaveBeenCalledWith('proposals/1/viejo.pdf')
  })

  it('si falla la base, borra el objeto recién subido y conserva el anterior', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2, pdfKey: 'proposals/1/viejo.pdf' })
    prisma.proposal.update.mockRejectedValue(new Error('db'))
    const res = await req('put', '/proposals/5/pdf').attach('file', PDF, 'p.pdf')
    expect(res.status).toBe(500)
    expect(storage.deleteObject.mock.calls).toEqual([['proposals/1/nuevo.pdf']])
  })

  it('rechaza lo que no es un PDF aunque se llame .pdf, y la falta de archivo', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2 })
    expect((await req('put', '/proposals/5/pdf').attach('file', Buffer.from('<html>hola</html>'), 'p.pdf')).status).toBe(400)
    expect((await req('put', '/proposals/5/pdf').field('title', 'x')).status).toBe(400)
    expect(storage.putObject).not.toHaveBeenCalled()
  })

  it('404 si la propuesta no es de ese lead y workspace', async () => {
    prisma.proposal.findFirst.mockResolvedValue(null)
    expect((await req('put', '/proposals/5/pdf').attach('file', PDF, 'p.pdf')).status).toBe(404)
    expect(prisma.proposal.findFirst).toHaveBeenCalledWith({ where: { id: 5, workspaceId: 1, leadId: 1 } })
  })
})

describe('POST /proposals/pdf', () => {
  it('crea una versión nueva confirmada, con el nombre del archivo como título', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ version: 3 })
    const res = await req('post', '/proposals/pdf').field('plans', JSON.stringify(PLANS)).attach('file', PDF, 'Propuesta Acme.pdf')
    expect(res.status).toBe(201)
    expect(prisma.proposal.create.mock.calls[0][0].data).toMatchObject({
      version: 4, title: 'Propuesta Acme', status: 'confirmed', services: ['SEO'], pdfKey: 'proposals/1/nuevo.pdf', publicToken: expect.any(String),
    })
  })
})

describe('DELETE', () => {
  it('quitar el PDF deja la propuesta original', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2, pdfKey: 'proposals/1/a.pdf', doc: { blocks: [] } })
    expect((await req('delete', '/proposals/5/pdf')).status).toBe(200)
    expect(prisma.proposal.update.mock.calls[0][0].data).toMatchObject({ pdfKey: null, pdfName: null })
    expect(storage.deleteObject).toHaveBeenCalledWith('proposals/1/a.pdf')
  })

  it('409 si la propuesta es solo el PDF: quitarlo la dejaría vacía', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, leadId: 1, version: 2, pdfKey: 'proposals/1/a.pdf', doc: null, content: null })
    expect((await req('delete', '/proposals/5/pdf')).status).toBe(409)
    expect(storage.deleteObject).not.toHaveBeenCalled()
  })

  it('eliminar la propuesta o el lead borra también el archivo', async () => {
    prisma.proposal.findFirst.mockResolvedValue({ id: 5, pdfKey: 'proposals/1/a.pdf' })
    await req('delete', '/proposals/5')
    expect(storage.deleteObject).toHaveBeenCalledWith('proposals/1/a.pdf')

    prisma.proposal.count.mockResolvedValue(0)
    prisma.proposal.findMany.mockResolvedValue([{ pdfKey: 'proposals/1/b.pdf' }])
    expect((await req('delete', '')).status).toBe(200)
    expect(storage.deleteObjects).toHaveBeenCalledWith(['proposals/1/b.pdf'])
  })
})

describe('link público', () => {
  const pub = path => request(app).get(`/api/public/proposal/abc${path}`)
  const row = { title: 'P', doc: { blocks: [] }, plans: PLANS, content: null, version: 1, status: 'confirmed', workspaceId: 1, pdfKey: 'proposals/1/a.pdf', pdfName: 'P.pdf', pdfSize: 10, createdAt: new Date(), lead: { company: { name: 'Acme' } } }

  it('con PDF final no manda el documento viejo, los planes ni la key', async () => {
    prisma.proposal.findUnique.mockResolvedValue(row)
    const { body } = await pub('')
    expect(body.pdf).toEqual({ name: 'P.pdf', size: 10 })
    for (const k of ['doc', 'content', 'plans', 'pdfKey']) expect(body).not.toHaveProperty(k)
  })

  it('firma la URL solo si está confirmada', async () => {
    prisma.proposal.findUnique.mockResolvedValue(row)
    expect((await pub('/pdf?inline=1')).body.url).toBe('https://r2/firmada')
    expect(storage.presignGet).toHaveBeenCalledWith('proposals/1/a.pdf', expect.objectContaining({ disposition: 'inline', contentType: 'application/pdf' }))
    prisma.proposal.findUnique.mockResolvedValue({ ...row, status: 'draft' })
    expect((await pub('/pdf')).status).toBe(404)
  })
})
