/**
 * La clave de idempotencia de ARCA se generaba en cada pedido: si la respuesta se perdía
 * (corte, timeout) y la persona volvía a apretar "Guardar", se emitía una SEGUNDA
 * factura real. Ahora la clave la genera el modal al abrirse y se manda en cada intento:
 * - un reintento con la misma clave devuelve la factura ya creada, sin llamar a ARCA;
 * - si quedó indeterminada (y ya no está en vuelo), retoma su conciliación con recover();
 * - dos pedidos simultáneos con la misma clave no crean dos filas;
 * - la clave tiene que ser un UUID; la de otro workspace no se revela.
 */
jest.mock('../../src/lib/prisma', () => ({
  financeItem:    { findFirst: jest.fn() },
  financeIssuer:  { findFirst: jest.fn(), findUnique: jest.fn() },
  financeInvoice: { findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
}))
jest.mock('../../src/lib/arcaClient', () => ({
  getArcaClient: jest.fn(), toMinorUnits: jest.fn(), formatVoucherNumber: jest.fn((p, n) => `${p}-${n}`),
  buildArcaItems: jest.fn(() => []),
}))
jest.mock('../../src/lib/arcaVoucherDocument', () => ({ getIssuedVoucher: jest.fn().mockResolvedValue({ salesPoint: 1, voucherType: 1, number: 5 }) }))
jest.mock('../../src/lib/financeAudit', () => ({ logFinanceAudit: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { getArcaClient } = require('../../src/lib/arcaClient')
const ctrl = require('../../src/controllers/finanzas/invoices.controller')

const KEY = '0b9f2c1e-6f1a-4d55-9a4e-2f3c8d7e6a10'
const ITEM = { id: 5, workspaceId: 10, name: 'Acme', ivaCondition: 'responsable_inscripto', taxId: '30-11111111-1', tracksAccount: true }
const ISSUER = { id: 3, workspaceId: 10, name: 'Bliss SRL', active: true, taxCondition: 'monotributo', salesPoint: 2 }
const row = (extra = {}) => ({
  id: 77, workspaceId: 10, kind: 'invoice', itemId: 5, issuerId: 3, relatedInvoiceId: null,
  arcaIdempotencyKey: KEY, arcaStatus: 'authorized', arcaResponseRaw: { voucher: {} }, cae: '123', number: '0002-00000010',
  amount: '1000', currency: 'ARS', collections: [], createdAt: new Date(Date.now() - 10 * 60 * 1000), deletedAt: null,
  dueDate: new Date('2099-01-01'), ...extra,
})
const arca = { issue: jest.fn(), recover: jest.fn(), issueCreditNote: jest.fn() }

function call(handler, body, params = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    const req = { workspace: { id: 10, financeIvaMode: 'add' }, user: { userId: 1 }, body, params }
    Promise.resolve(handler(req, res, (err) => err ? resolve({ statusCode: err.status ?? 500, body: { error: err.message } }) : null)).catch(reject)
  })
}
const invoiceBody = (extra = {}) => ({ itemId: 5, issuerId: 3, issueDate: '2026-12-19', dueDate: '2026-12-29', concept: 'Fee', amount: 1000, idempotencyKey: KEY, ...extra })
const authorized = { kind: 'authorized', voucher: { salesPoint: 2, number: 10, cae: '123', caeExpiry: '2027-01-01', voucherClass: 'C', totals: {} } }

beforeEach(() => {
  jest.clearAllMocks()
  getArcaClient.mockResolvedValue(arca)
  prisma.financeItem.findFirst.mockResolvedValue(ITEM)
  prisma.financeIssuer.findFirst.mockResolvedValue(ISSUER)
  prisma.financeIssuer.findUnique.mockResolvedValue(ISSUER)
  prisma.financeInvoice.findUnique.mockResolvedValue(null)
  prisma.financeInvoice.create.mockImplementation(async ({ data }) => ({ id: 77, ...data }))
  prisma.financeInvoice.update.mockImplementation(async ({ data }) => row(data))
  arca.issue.mockResolvedValue(authorized)
})

describe('factura', () => {
  test('primera vez: emite con la clave que mandó el modal', async () => {
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.statusCode).toBe(201)
    expect(prisma.financeInvoice.create.mock.calls[0][0].data.arcaIdempotencyKey).toBe(KEY)
    expect(arca.issue).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: KEY })
  })

  test('reintento después de un corte: devuelve la ya emitida y NO llama a ARCA de nuevo', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row())
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ id: 77, cae: '123' })
    expect(prisma.financeInvoice.create).not.toHaveBeenCalled()
    expect(arca.issue).not.toHaveBeenCalled()
  })

  test('reintento de una que quedó indeterminada: retoma la conciliación con recover(), no emite', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ arcaStatus: 'indeterminate', arcaResponseRaw: { error: 'ETIMEDOUT' }, cae: null }))
    arca.recover.mockResolvedValue(authorized)
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(arca.recover).toHaveBeenCalledWith(KEY)
    expect(arca.issue).not.toHaveBeenCalled()
    expect(res.body.arcaStatus).toBe('authorized')
  })

  test('reintento mientras el primero sigue hablando con ARCA: la devuelve tal cual, sin recover()', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ arcaStatus: 'indeterminate', arcaResponseRaw: null, cae: null, createdAt: new Date() }))
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.body.arcaStatus).toBe('indeterminate')
    expect(arca.recover).not.toHaveBeenCalled()
    expect(arca.issue).not.toHaveBeenCalled()
  })

  test('dos pedidos simultáneos: el segundo choca con la clave única y devuelve la fila del primero', async () => {
    prisma.financeInvoice.findUnique
      .mockResolvedValueOnce(null)                                   // el chequeo inicial no la ve
      .mockResolvedValueOnce(row({ arcaStatus: 'indeterminate', arcaResponseRaw: null, createdAt: new Date() }))
    prisma.financeInvoice.create.mockRejectedValue(Object.assign(new Error('Unique'), { code: 'P2002' }))
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.body).toMatchObject({ id: 77, arcaStatus: 'indeterminate' })
    expect(arca.issue).not.toHaveBeenCalled()
  })

  test('la clave ya se usó para otro cliente: 409, no emite', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ itemId: 99 }))
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.statusCode).toBe(409)
    expect(arca.issue).not.toHaveBeenCalled()
  })

  test('clave de otro workspace: 409 sin devolver sus datos', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ workspaceId: 999 }))
    const res = await call(ctrl.createInvoice, invoiceBody())
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ error: expect.any(String) })
  })

  test('clave que no es UUID: 400', async () => {
    const res = await call(ctrl.createInvoice, invoiceBody({ idempotencyKey: 'abc' }))
    expect(res.statusCode).toBe(400)
    expect(prisma.financeInvoice.create).not.toHaveBeenCalled()
  })

  test('sin clave (clientes viejos): genera una y emite', async () => {
    const res = await call(ctrl.createInvoice, invoiceBody({ idempotencyKey: undefined }))
    expect(res.statusCode).toBe(201)
    expect(prisma.financeInvoice.create.mock.calls[0][0].data.arcaIdempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('nota de crédito', () => {
  const ORIGINAL = row({ id: 50, arcaIdempotencyKey: 'otra', issuer: ISSUER, item: ITEM, kind: 'invoice', ivaRate: null })
  beforeEach(() => { prisma.financeInvoice.findFirst.mockResolvedValue(ORIGINAL) })

  test('reintento de una nota ya emitida: la devuelve, no choca con "ya tiene nota de crédito"', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ id: 78, kind: 'credit_note', relatedInvoiceId: 50 }))
    const res = await call(ctrl.createCreditNote, { idempotencyKey: KEY }, { id: '50' })
    expect(res.statusCode).toBe(200)
    expect(res.body.id).toBe(78)
    expect(arca.issueCreditNote).not.toHaveBeenCalled()
  })
})

describe('GET /invoices/by-key/:key', () => {
  test('existe: la devuelve y dice si sigue en vuelo', async () => {
    prisma.financeInvoice.findUnique.mockResolvedValue(row({ arcaStatus: 'indeterminate', arcaResponseRaw: null, createdAt: new Date() }))
    const res = await call(ctrl.getByIdempotencyKey, {}, { key: KEY })
    expect(res.body).toMatchObject({ id: 77, inFlight: true })
    expect(arca.recover).not.toHaveBeenCalled()
  })

  test('no existe: 404 (no se llegó a crear, se puede reintentar con la misma clave)', async () => {
    const res = await call(ctrl.getByIdempotencyKey, {}, { key: KEY })
    expect(res.statusCode).toBe(404)
  })
})
