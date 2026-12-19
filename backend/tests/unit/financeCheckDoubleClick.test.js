/**
 * Acreditar o rechazar un cheque dos veces a la vez (doble clic): los dos pedidos pasaban
 * el chequeo de "pendiente" antes de que alguno guardara, y al acreditar se cargaban los
 * impuestos dos veces. Ahora el cambio de estado es condicional (`updateMany` con
 * status 'pending') y el segundo recibe 409 sin tocar nada más.
 */
jest.mock('../../src/lib/prisma', () => {
  const m = {
    financeCheck:    { findFirst: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    financeMovement: { update: jest.fn() },
    financeAccount:  { findFirst: jest.fn() },
  }
  m.$transaction = jest.fn(fn => fn(m))
  return m
})
jest.mock('../../src/lib/financeAudit', () => ({ logFinanceAudit: jest.fn() }))
jest.mock('../../src/controllers/finanzas/_shared', () => ({
  ...jest.requireActual('../../src/controllers/finanzas/_shared'),
  resolveAndApplyTaxes: jest.fn(),
}))

const prisma = require('../../src/lib/prisma')
const { resolveAndApplyTaxes } = require('../../src/controllers/finanzas/_shared')
const { creditCheck, rejectCheck } = require('../../src/controllers/finanzas/checks.controller')

function call(handler, body = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    handler({ workspace: { id: 1 }, user: { userId: 1 }, params: { id: '4' }, body }, res,
      (err) => resolve({ statusCode: err.status ?? 500, body: { error: err.message } }))
  })
}
const CREDIT = { creditedAt: '2026-12-19', creditedAccountId: 3, taxIds: [7] }

beforeEach(() => {
  jest.clearAllMocks()
  prisma.financeCheck.findFirst.mockResolvedValue({ id: 4, number: '001', status: 'pending', movementId: 50, movement: { amount: '1000', itemId: 5, item: { name: 'Acme' } } })
  prisma.financeAccount.findFirst.mockResolvedValue({ id: 3, name: 'Galicia', currency: 'ARS' })
  prisma.financeCheck.findUnique.mockResolvedValue({ id: 4 })
})

test('acreditar: el que llega segundo (ya no está pendiente) recibe 409 y no carga impuestos', async () => {
  prisma.financeCheck.updateMany.mockResolvedValue({ count: 0 })
  const res = await call(creditCheck, CREDIT)
  expect(res.statusCode).toBe(409)
  expect(prisma.financeCheck.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 4, status: 'pending' } }))
  expect(resolveAndApplyTaxes).not.toHaveBeenCalled()
  expect(prisma.financeMovement.update).not.toHaveBeenCalled()
})

test('acreditar: el primero sigue funcionando igual', async () => {
  prisma.financeCheck.updateMany.mockResolvedValue({ count: 1 })
  const res = await call(creditCheck, CREDIT)
  expect(res.statusCode).toBe(200)
  expect(prisma.financeMovement.update).toHaveBeenCalledWith({ where: { id: 50 }, data: { date: expect.any(Date), accountId: 3 } })
  expect(resolveAndApplyTaxes).toHaveBeenCalledTimes(1)
})

test('rechazar: el segundo recibe 409 y no vuelve a borrar el movimiento', async () => {
  prisma.financeCheck.updateMany.mockResolvedValue({ count: 0 })
  const res = await call(rejectCheck)
  expect(res.statusCode).toBe(409)
  expect(prisma.financeMovement.update).not.toHaveBeenCalled()
})

test('acreditar en una cuenta de otra moneda que el cheque: 400 y no cambia nada', async () => {
  prisma.financeCheck.findFirst.mockResolvedValue({ id: 4, number: '001', status: 'pending', movementId: 50, movement: { amount: '1000', itemId: 5, account: { currency: 'ARS' } } })
  prisma.financeAccount.findFirst.mockResolvedValue({ id: 9, name: 'Cuenta USD', currency: 'USD' })
  const res = await call(creditCheck, { ...CREDIT, creditedAccountId: 9 })
  expect(res.statusCode).toBe(400)
  expect(res.body.error).toMatch(/ARS/)
  expect(prisma.financeCheck.updateMany).not.toHaveBeenCalled()
})
