/**
 * Saldos de clientes por moneda. Antes la cuenta corriente sumaba pesos con
 * dólares: una factura de USD 1.000 y otra de $500.000 daban "facturado
 * 501.000". Ahora cada moneda tiene su saldo, y un cobro en pesos imputado a
 * una factura en dólares cancela lo convertido (`invoiceAppliedAmount`).
 */
jest.mock('../../src/lib/prisma', () => ({
  financeItem:     { findMany: jest.fn(), findFirst: jest.fn() },
  financeMovement: { findMany: jest.fn() },
  financeInvoice:  { findMany: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const { summarizeCustomer, listCustomers, getLedger } = require('../../src/controllers/finanzas/customers.controller')

const D = s => new Date(`${s}T12:00:00Z`)
const FUTURE = D('2099-01-01')
const PAST = D('2020-01-01')

function inv(over) {
  return { id: 1, number: 'FC A 1', concept: 'Fee', amount: '0', currency: 'ARS', kind: 'invoice', arcaStatus: null, issueDate: D('2026-11-01'), dueDate: FUTURE, collections: [], attachments: [], ...over }
}

function call(handler, req) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    handler({ workspace: { id: 1 }, query: {}, params: {}, ...req }, res, (err) => resolve({ statusCode: 500, body: { error: err.message } }))
  })
}

beforeEach(() => jest.clearAllMocks())

describe('summarizeCustomer', () => {
  it('no mezcla monedas: un saldo por moneda, pesos primero', () => {
    const s = summarizeCustomer({
      invoices: [
        inv({ id: 1, amount: '1000', currency: 'USD' }),
        inv({ id: 2, amount: '500000', currency: 'ARS', collections: [{ amount: '200000', withholdingAmount: null }] }),
      ],
      onAccountMovements: [{ amount: '100', withholdingAmount: null, currency: 'USD' }],
    })
    expect(s.balances).toEqual([
      { currency: 'ARS', facturado: '500000', cobrado: '200000', saldo: '300000', status: 'pending' },
      { currency: 'USD', facturado: '1000', cobrado: '100', saldo: '900', status: 'pending' },
    ])
  })

  it('un cobro en pesos imputado a la factura en dólares cancela lo convertido, no los pesos', () => {
    const s = summarizeCustomer({
      invoices: [inv({ amount: '1000', currency: 'USD', collections: [{ amount: '1200000', withholdingAmount: null, invoiceAppliedAmount: '1000' }] })],
      onAccountMovements: [],
    })
    expect(s.balances).toEqual([{ currency: 'USD', facturado: '1000', cobrado: '1000', saldo: '0', status: 'current' }])
    expect(s.status).toBe('current')
  })

  it('el estado general es el peor: vencido en una moneda alcanza', () => {
    const s = summarizeCustomer({
      invoices: [inv({ amount: '100', currency: 'USD', dueDate: PAST }), inv({ id: 2, amount: '100' })],
      onAccountMovements: [],
    })
    expect(s.balances.map(b => b.status)).toEqual(['pending', 'overdue'])
    expect(s.status).toBe('overdue')
  })

  it('sin facturas ni cobros: ARS en cero', () => {
    expect(summarizeCustomer({ invoices: [], onAccountMovements: [] }).balances)
      .toEqual([{ currency: 'ARS', facturado: '0', cobrado: '0', saldo: '0', status: 'current' }])
  })
})

describe('GET /customers', () => {
  it('los cobros a cuenta cancelan en la moneda de su cuenta; "solo con saldo" mira todas las monedas', async () => {
    prisma.financeItem.findMany.mockResolvedValue([
      { id: 1, name: 'Acme', invoices: [inv({ amount: '1000', currency: 'USD' })] },
      { id: 2, name: 'Beta', invoices: [inv({ amount: '500' })] },
    ])
    prisma.financeMovement.findMany.mockResolvedValue([
      { itemId: 2, amount: '500', withholdingAmount: null, account: { currency: 'ARS' } },
      { itemId: 1, amount: '1000', withholdingAmount: null, account: { currency: 'ARS' } }, // a cuenta en pesos: no toca la deuda en USD
    ])
    const res = await call(listCustomers, { query: { onlyWithBalance: 'true' } })
    expect(res.body.map(c => c.name)).toEqual(['Acme'])
    expect(res.body[0].balances).toEqual([
      { currency: 'ARS', facturado: '0', cobrado: '1000', saldo: '-1000', status: 'current' },
      { currency: 'USD', facturado: '1000', cobrado: '0', saldo: '1000', status: 'pending' },
    ])
    expect(res.body[0]).not.toHaveProperty('saldo')
  })
})

describe('GET /customers/:id/ledger', () => {
  beforeEach(() => {
    prisma.financeItem.findFirst.mockResolvedValue({ id: 1 })
    prisma.financeInvoice.findMany.mockResolvedValue([
      inv({ id: 1, amount: '1000', currency: 'USD', issueDate: D('2026-11-01') }),
      inv({ id: 2, amount: '300000', currency: 'ARS', issueDate: D('2026-11-02') }),
    ])
    prisma.financeMovement.findMany.mockResolvedValue([
      { id: 7, date: D('2026-11-10'), amount: '1200000', withholdingAmount: null, invoiceAppliedAmount: '1000', accountApplication: 'invoice',
        account: { name: 'Galicia', currency: 'ARS' }, invoice: { number: 'FC E 1', currency: 'USD' }, check: null },
      { id: 8, date: D('2026-11-11'), amount: '100000', withholdingAmount: null, invoiceAppliedAmount: null, accountApplication: 'on_account',
        account: { name: 'Galicia', currency: 'ARS' }, invoice: null, check: null },
    ])
  })

  it('sin moneda: arranca en pesos y lista las monedas del cliente', async () => {
    const res = await call(getLedger, { params: { id: '1' } })
    expect(res.body.currency).toBe('ARS')
    expect(res.body.currencies).toEqual(['ARS', 'USD'])
    expect(res.body.rows.map(r => [r.id, r.balance])).toEqual([['inv2', '300000'], ['mov8', '200000']])
  })

  it('en USD: el cobro en pesos cancela lo convertido y dice cuánto entró de verdad', async () => {
    const res = await call(getLedger, { params: { id: '1' }, query: { currency: 'USD' } })
    expect(res.body.rows.map(r => [r.id, r.cobrado, r.balance])).toEqual([['inv1', '0', '1000'], ['mov7', '1000', '0']])
    expect(res.body.rows[1].received).toEqual({ amount: '1200000', currency: 'ARS' })
  })
})
