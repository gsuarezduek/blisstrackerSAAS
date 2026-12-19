/**
 * Una factura o nota que quedó pendiente de confirmar con ARCA ('indeterminate' /
 * 'conflict') puede estar emitida. Antes el borrado solo se bloqueaba con CAE, así que
 * se podía esconder una factura real; y la búsqueda de una nota de crédito previa solo
 * miraba las 'authorized', así que se podía anular la misma factura dos veces.
 */
jest.mock('../../src/lib/prisma', () => ({
  financeInvoice: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
}))
jest.mock('../../src/lib/arcaClient', () => ({
  getArcaClient: jest.fn(), toMinorUnits: jest.fn(), formatVoucherNumber: jest.fn(), buildArcaItems: jest.fn(() => []),
}))
jest.mock('../../src/lib/arcaVoucherDocument', () => ({ getIssuedVoucher: jest.fn() }))
jest.mock('../../src/lib/financeAudit', () => ({ logFinanceAudit: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { getArcaClient } = require('../../src/lib/arcaClient')
const ctrl = require('../../src/controllers/finanzas/invoices.controller')

function call(handler, params, body = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    const req = { workspace: { id: 10 }, user: { userId: 1 }, params, body }
    Promise.resolve(handler(req, res, (err) => err ? resolve({ statusCode: err.status ?? 500, body: { error: err.message } }) : null)).catch(reject)
  })
}
const invoice = (extra) => ({ id: 5, workspaceId: 10, issuerId: 3, cae: null, number: null, kind: 'invoice', item: { name: 'Acme' }, ...extra })

beforeEach(() => { jest.clearAllMocks(); prisma.financeInvoice.update.mockResolvedValue({}) })

describe('borrar', () => {
  test.each(['indeterminate', 'conflict'])('pendiente de confirmar con ARCA (%s): 409, no se borra', async (arcaStatus) => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ arcaStatus }))
    const res = await call(ctrl.deleteInvoice, { id: '5' })
    expect(res.statusCode).toBe(409)
    expect(res.body.error).toMatch(/Reconciliala/)
    expect(prisma.financeInvoice.update).not.toHaveBeenCalled()
  })

  test('rechazada por ARCA (no se emitió nada): se puede borrar', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ arcaStatus: 'rejected' }))
    const res = await call(ctrl.deleteInvoice, { id: '5' })
    expect(res.body).toEqual({ ok: true })
  })

  test('informativa (sin emisor): se puede borrar', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ issuerId: null, arcaStatus: null, number: 'FC 1' }))
    expect((await call(ctrl.deleteInvoice, { id: '5' })).body).toEqual({ ok: true })
  })

  test('con CAE: 409 como siempre', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ arcaStatus: 'authorized', cae: '123' }))
    expect((await call(ctrl.deleteInvoice, { id: '5' })).statusCode).toBe(409)
  })
})

describe('nota de crédito: la previa pendiente también cuenta', () => {
  const ORIGINAL = invoice({ arcaStatus: 'authorized', cae: '123', amount: '1000', issuer: { id: 3, active: true }, item: { id: 7, name: 'Acme' } })
  beforeEach(() => {
    prisma.financeInvoice.findUnique.mockResolvedValue(null) // la clave no se usó
  })

  test('hay una nota indeterminada: 409 y no llama a ARCA', async () => {
    prisma.financeInvoice.findFirst
      .mockResolvedValueOnce(ORIGINAL)
      .mockResolvedValueOnce({ id: 9, arcaStatus: 'indeterminate' })
    const res = await call(ctrl.createCreditNote, { id: '5' })
    expect(res.statusCode).toBe(409)
    expect(res.body.error).toMatch(/pendiente de confirmar/)
    const where = prisma.financeInvoice.findFirst.mock.calls[1][0].where
    expect(where.arcaStatus).toEqual({ in: ['authorized', 'indeterminate', 'conflict'] })
    expect(getArcaClient).not.toHaveBeenCalled()
  })

  test('hay una nota autorizada: el mensaje de siempre', async () => {
    prisma.financeInvoice.findFirst
      .mockResolvedValueOnce(ORIGINAL)
      .mockResolvedValueOnce({ id: 9, arcaStatus: 'authorized' })
    const res = await call(ctrl.createCreditNote, { id: '5' })
    expect(res.statusCode).toBe(409)
    expect(res.body.error).toMatch(/ya tiene una nota de crédito emitida/)
  })
})
