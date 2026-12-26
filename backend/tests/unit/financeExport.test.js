jest.mock('../../src/lib/prisma', () => ({
  financeExportJob: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
  financeInvoice:   { findMany: jest.fn(), count: jest.fn() },
  workspace:        { findUnique: jest.fn() },
  notification:     { create: jest.fn() },
}))
jest.mock('../../src/services/objectStorage.service', () => ({
  isConfigured: jest.fn(() => true),
  putObject: jest.fn(),
  presignGet: jest.fn(),
  getObjectStream: jest.fn(),
  deleteObjects: jest.fn(),
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/controllers/finanzas/invoicePrint.controller', () => ({ renderInvoicePdf: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const objectStorage = require('../../src/services/objectStorage.service')
const { emitTo } = require('../../src/lib/socket')
const { renderInvoicePdf } = require('../../src/controllers/finanzas/invoicePrint.controller')
const { runInvoiceExport, purgeExpiredExports } = require('../../src/services/financeExport.service')
const ctrl = require('../../src/controllers/finanzas/invoices.controller')

const JOB = { id: 9, workspaceId: 5, userId: 7, invoiceIds: [1, 2], status: 'pending', total: 2 }
const inv = (id, extra = {}) => ({ id, number: `FC ${id}`, kind: 'invoice', cae: '1', attachments: [], ...extra })

beforeEach(() => {
  jest.clearAllMocks()
  objectStorage.isConfigured.mockReturnValue(true)
  prisma.financeExportJob.findUnique.mockResolvedValue({ ...JOB })
  prisma.financeExportJob.update.mockResolvedValue({})
  prisma.workspace.findUnique.mockResolvedValue({ slug: 'bliss' })
  prisma.notification.create.mockResolvedValue({})
  objectStorage.putObject.mockResolvedValue({ key: 'finance/5/exports/x.bin', size: 321 })
})

describe('runInvoiceExport', () => {
  test('arma el zip, lo sube a R2, lo deja listo por 24 h y avisa a quien lo pidió', async () => {
    prisma.financeInvoice.findMany.mockResolvedValue([inv(1), inv(2)])
    renderInvoicePdf.mockResolvedValue(Buffer.from('%PDF'))
    await runInvoiceExport(9)

    expect(prisma.financeInvoice.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: [1, 2] }, workspaceId: 5, deletedAt: null })
    expect(renderInvoicePdf).toHaveBeenCalledWith(1, 'bliss')
    const [buf, mime, opts] = objectStorage.putObject.mock.calls[0]
    expect(buf.subarray(0, 2).toString()).toBe('PK') // es un zip de verdad
    expect(mime).toBe('application/zip')
    expect(opts.prefix).toBe('finance/5/exports')

    const final = prisma.financeExportJob.update.mock.calls.at(-1)[0].data
    expect(final).toMatchObject({ status: 'completed', objectKey: 'finance/5/exports/x.bin', fileSize: 321, skipped: 0, done: 2 })
    expect(final.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 3600 * 1000)
    // progreso por factura (refresca updatedAt para el barrido de colgados)
    expect(prisma.financeExportJob.update.mock.calls.filter(([a]) => 'done' in a.data && !a.data.status)).toHaveLength(2)

    expect(prisma.notification.create.mock.calls[0][0].data).toMatchObject({ userId: 7, workspaceId: 5, type: 'FINANCE_EXPORT' })
    expect(emitTo).toHaveBeenCalledWith('user:7', 'notification:new', { type: 'FINANCE_EXPORT' })
  })

  test('las que no se pudieron renderizar se cuentan como salteadas', async () => {
    prisma.financeInvoice.findMany.mockResolvedValue([inv(1), inv(2)])
    renderInvoicePdf.mockResolvedValueOnce(Buffer.from('%PDF')).mockRejectedValueOnce(new Error('timeout'))
    await runInvoiceExport(9)
    expect(prisma.financeExportJob.update.mock.calls.at(-1)[0].data).toMatchObject({ status: 'completed', skipped: 1 })
    expect(prisma.notification.create.mock.calls[0][0].data.message).toMatch(/1 sin PDF oficial/)
  })

  test('sin nada para bajar queda fallido con el motivo para la persona', async () => {
    prisma.financeInvoice.findMany.mockResolvedValue([inv(1, { cae: null })])
    await runInvoiceExport(9)
    expect(objectStorage.putObject).not.toHaveBeenCalled()
    const final = prisma.financeExportJob.update.mock.calls.at(-1)[0].data
    expect(final.status).toBe('failed')
    expect(final.errorMsg).toMatch(/Ninguna de las facturas seleccionadas/)
  })

  test('un error inesperado no se filtra al mensaje', async () => {
    prisma.financeInvoice.findMany.mockResolvedValue([inv(1)])
    renderInvoicePdf.mockResolvedValue(Buffer.from('%PDF'))
    objectStorage.putObject.mockRejectedValue(new Error('R2 AccessDenied bucket=xyz'))
    await runInvoiceExport(9)
    const final = prisma.financeExportJob.update.mock.calls.at(-1)[0].data
    expect(final).toMatchObject({ status: 'failed', errorMsg: 'No se pudo armar el zip. Probá de nuevo en un rato.' })
  })

  test('un trabajo que ya no está pendiente no se vuelve a correr', async () => {
    prisma.financeExportJob.findUnique.mockResolvedValue({ ...JOB, status: 'running' })
    await runInvoiceExport(9)
    expect(prisma.financeExportJob.update).not.toHaveBeenCalled()
  })
})

describe('purgeExpiredExports', () => {
  test('borra de R2 y después las filas', async () => {
    prisma.financeExportJob.findMany.mockResolvedValue([{ id: 1, objectKey: 'a' }, { id: 2, objectKey: null }])
    expect(await purgeExpiredExports()).toBe(2)
    expect(objectStorage.deleteObjects).toHaveBeenCalledWith(['a'])
    expect(prisma.financeExportJob.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [1, 2] } } })
  })
})

describe('rutas', () => {
  const mockRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r }
  const req = (extra = {}) => ({ workspace: { id: 5, slug: 'bliss' }, user: { userId: 7 }, params: {}, body: {}, ...extra })

  test('POST download-zip con R2: crea el trabajo y responde 202', async () => {
    jest.useFakeTimers()
    prisma.financeInvoice.count.mockResolvedValue(2)
    prisma.financeExportJob.create.mockResolvedValue({ ...JOB, done: 0, createdAt: new Date() })
    const res = mockRes()
    await ctrl.downloadZip(req({ body: { ids: [1, 2, 2] } }), res, jest.fn())
    expect(prisma.financeExportJob.create.mock.calls[0][0].data).toEqual({ workspaceId: 5, userId: 7, invoiceIds: [1, 2], total: 2 })
    expect(res.status).toHaveBeenCalledWith(202)
    expect(res.json.mock.calls[0][0].job).toMatchObject({ id: 9, status: 'pending' })
    jest.useRealTimers()
  })

  test('más de 200 facturas → 413', async () => {
    const res = mockRes()
    await ctrl.downloadZip(req({ body: { ids: Array.from({ length: 201 }, (_, i) => i + 1) } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(413)
  })

  test('el zip de otra persona no se ve ni se baja', async () => {
    prisma.financeExportJob.findFirst.mockResolvedValue(null)
    const res = mockRes()
    await ctrl.downloadExport(req({ params: { id: '9' } }), res, jest.fn())
    expect(prisma.financeExportJob.findFirst.mock.calls[0][0].where).toEqual({ id: 9, workspaceId: 5, userId: 7 })
    expect(res.status).toHaveBeenCalledWith(404)
  })

  test('descarga: 409 si no está listo, 410 si venció, URL firmada si está', async () => {
    let res = mockRes()
    prisma.financeExportJob.findFirst.mockResolvedValue({ ...JOB, status: 'running' })
    await ctrl.downloadExport(req({ params: { id: '9' } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(409)

    res = mockRes()
    prisma.financeExportJob.findFirst.mockResolvedValue({ ...JOB, status: 'completed', objectKey: 'k', expiresAt: new Date(Date.now() - 1000) })
    await ctrl.downloadExport(req({ params: { id: '9' } }), res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(410)

    res = mockRes()
    prisma.financeExportJob.findFirst.mockResolvedValue({ ...JOB, status: 'completed', objectKey: 'k', expiresAt: new Date(Date.now() + 1000) })
    objectStorage.presignGet.mockResolvedValue('https://r2/firmada')
    await ctrl.downloadExport(req({ params: { id: '9' } }), res, jest.fn())
    expect(objectStorage.presignGet).toHaveBeenCalledWith('k', { filename: 'facturas.zip', contentType: 'application/zip' })
    expect(res.json).toHaveBeenCalledWith({ url: 'https://r2/firmada' })
  })
})
