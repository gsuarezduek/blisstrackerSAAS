// Un pago entregado en varios cheques: POST /movements con `checks` crea un
// movimiento + un cheque por cada uno, en una sola transacción, y los cheques
// comparten `paymentGroup`. GET /checks le suma a cada uno sus compañeros.
jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    featureFlag:     { findUnique: jest.fn() },
    financeMovement: {
      findUnique: jest.fn(),
      findMany:   jest.fn(),
      create:     jest.fn(),
      aggregate:  jest.fn(),
    },
    financeCheck:        { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    financeItem:         { findFirst: jest.fn() },
    financeCategory:     { findFirst: jest.fn() },
    financeAccount:      { findFirst: jest.fn() },
    financeInvoice:      { findFirst: jest.fn() },
    financeExtraPayment: { findFirst: jest.fn(), update: jest.fn(), count: jest.fn() },
    financeExtra:        { update: jest.fn() },
    financeAuditLog:     { create: jest.fn() },
  }
  m.$transaction = jest.fn(arg => (typeof arg === 'function' ? arg(m) : Promise.all(arg)))
  m.$queryRaw = jest.fn().mockResolvedValue([]) // pg_advisory_xact_lock
  return m
})

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const CUSTOMER_ID    = 5
const INVOICE_ID     = 10

function authHeader() {
  const token = jwt.sign(
    { userId: 1, workspaceId: WORKSPACE_ID, role: 'admin', isSuperAdmin: false, name: 'Test', email: 't@t.com' },
    SECRET,
  )
  return `Bearer ${token}`
}

function mockAccess() {
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss',
    disabledFeatureKeys: '[]', financeIvaMode: 'add',
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true }],
  })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'finanzas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
}

function mockRefs({ tracksAccount = true } = {}) {
  prisma.financeItem.findFirst.mockResolvedValue({ id: CUSTOMER_ID, name: 'Cliente Test', tracksAccount })
  prisma.financeCategory.findFirst.mockResolvedValue({ id: 2, name: 'Fee mensual', type: 'income' })
  prisma.financeAccount.findFirst.mockResolvedValue({ id: 3, name: 'Galicia', currency: 'ARS' })
  prisma.financeInvoice.findFirst.mockResolvedValue({
    id: INVOICE_ID, workspaceId: WORKSPACE_ID, itemId: CUSTOMER_ID, number: 'FC A 0001-00000161',
    amount: '300000', kind: 'invoice', arcaStatus: null,
  })
  prisma.financeMovement.aggregate.mockResolvedValue({ _sum: { amount: null, withholdingAmount: null } })
  let nextId = 100
  prisma.financeMovement.create.mockImplementation(({ data }) => Promise.resolve({ id: nextId++, ...data }))
  prisma.financeCheck.create.mockResolvedValue({})
  prisma.financeCheck.findFirst.mockResolvedValue(null)
  prisma.financeMovement.findMany.mockResolvedValue([])
  prisma.financeMovement.findUnique.mockResolvedValue({ id: 100 })
}

function post(body) {
  return request(app)
    .post('/api/finanzas/movements')
    .set('Authorization', authHeader())
    .set('X-Workspace', WORKSPACE_SLUG)
    .send(body)
}

const BASE = {
  type: 'income', date: '2026-12-10', itemId: CUSTOMER_ID, categoryId: 2, accountId: 3,
  paymentMethod: 'check', accountApplication: 'invoice', invoiceId: INVOICE_ID, note: 'Pago factura 161',
}

const THREE_CHECKS = [
  { number: '001', estimatedCollectionDate: '2026-12-20', amount: 100000 },
  { number: '002', estimatedCollectionDate: '2027-01-20', amount: 100000 },
  { number: '003', estimatedCollectionDate: '2027-02-20', amount: 100000 },
]

beforeEach(() => {
  jest.clearAllMocks()
  mockAccess()
  mockRefs()
})

describe('POST /api/finanzas/movements — el mismo cheque no se carga dos veces', () => {
  it('ya hay un cheque vivo con ese número para el item (doble clic, dos pestañas): 409 y no crea nada', async () => {
    prisma.financeCheck.findFirst.mockResolvedValue({ number: '002' })
    const res = await post({ ...BASE, amount: 1, checks: THREE_CHECKS })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/N° 002/)
    expect(prisma.$queryRaw).toHaveBeenCalled() // lock por item: el segundo pedido espera al primero
    const { where } = prisma.financeCheck.findFirst.mock.calls[0][0]
    expect(where).toMatchObject({ workspaceId: WORKSPACE_ID, number: { in: ['001', '002', '003'] }, deletedAt: null, status: { not: 'rejected' }, movement: { itemId: CUSTOMER_ID, deletedAt: null } })
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('dos cheques con el mismo número en el mismo pago: 400', async () => {
    const checks = [THREE_CHECKS[0], { ...THREE_CHECKS[1], number: '001' }]
    const res = await post({ ...BASE, amount: 1, checks })
    expect(res.status).toBe(400)
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('un pago sin cheque no toma el lock ni busca duplicados', async () => {
    await post({ ...BASE, paymentMethod: 'transfer', amount: 1000 })
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
    expect(prisma.financeCheck.findFirst).not.toHaveBeenCalled()
  })
})

describe('POST /api/finanzas/movements — un pago en varios cheques', () => {
  it('crea un movimiento y un cheque por cada uno, con el mismo paymentGroup', async () => {
    const res = await post({ ...BASE, amount: 1, checks: THREE_CHECKS })
    expect(res.status).toBe(201)

    expect(prisma.financeMovement.create).toHaveBeenCalledTimes(3)
    const movements = prisma.financeMovement.create.mock.calls.map(c => c[0].data)
    // Cada movimiento lleva el monto de SU cheque (el `amount` del body se ignora)
    expect(movements.map(m => m.amount)).toEqual(['100000', '100000', '100000'])
    // y comparte el resto: factura, cuenta, nota
    for (const m of movements) {
      expect(m).toMatchObject({ invoiceId: INVOICE_ID, accountApplication: 'invoice', accountId: 3, paymentMethod: 'check', note: 'Pago factura 161' })
    }

    expect(prisma.financeCheck.create).toHaveBeenCalledTimes(3)
    const checks = prisma.financeCheck.create.mock.calls.map(c => c[0].data)
    expect(checks.map(c => c.number)).toEqual(['001', '002', '003'])
    expect(checks.map(c => c.movementId)).toEqual([100, 101, 102])
    const group = checks[0].paymentGroup
    expect(group).toEqual(expect.any(String))
    expect(checks.every(c => c.paymentGroup === group)).toBe(true)

    // Todo en una sola transacción, y una línea de historial por movimiento
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.financeAuditLog.create).toHaveBeenCalledTimes(3)
  })

  it('valida el tope de la factura contra el TOTAL de los cheques', async () => {
    const res = await post({
      ...BASE,
      checks: [...THREE_CHECKS, { number: '004', estimatedCollectionDate: '2027-03-20', amount: 1 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/supera el saldo pendiente/)
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('rechaza si a un cheque le falta el número, la fecha o el monto, y dice cuál', async () => {
    const missingNumber = await post({ ...BASE, checks: [THREE_CHECKS[0], { ...THREE_CHECKS[1], number: ' ' }] })
    expect(missingNumber.status).toBe(400)
    expect(missingNumber.body.error).toMatch(/cheque 2/)

    const badAmount = await post({ ...BASE, checks: [THREE_CHECKS[0], { ...THREE_CHECKS[1], amount: 0 }] })
    expect(badAmount.status).toBe(400)
    expect(badAmount.body.error).toMatch(/Monto inválido en el cheque 2/)

    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('las retenciones van solo en el primer movimiento', async () => {
    const res = await post({
      ...BASE, withholdingAmount: 15000,
      checks: [
        { number: '001', estimatedCollectionDate: '2026-12-20', amount: 142500 },
        { number: '002', estimatedCollectionDate: '2027-01-20', amount: 142500 },
      ],
    })
    expect(res.status).toBe(201)
    const movements = prisma.financeMovement.create.mock.calls.map(c => c[0].data)
    expect(movements.map(m => m.withholdingAmount)).toEqual(['15000', null])
  })

  it('con un item sin cuenta corriente, cada cheque guarda el N° de factura de texto libre', async () => {
    mockRefs({ tracksAccount: false })
    const res = await post({
      ...BASE, accountApplication: undefined, invoiceId: undefined,
      checks: THREE_CHECKS.slice(0, 2).map(c => ({ ...c, invoiceNumber: 'A-123' })),
    })
    expect(res.status).toBe(201)
    const checks = prisma.financeCheck.create.mock.calls.map(c => c[0].data)
    expect(checks.map(c => c.invoiceNumber)).toEqual(['A-123', 'A-123'])
  })

  it('a una factura de otra moneda: lo que cancela el pago se reparte entre los cheques y la suma da exacto', async () => {
    // Factura en USD; tres cheques en pesos de $100.000 que cancelan USD 250 en total.
    prisma.financeInvoice.findFirst.mockResolvedValue({
      id: INVOICE_ID, workspaceId: WORKSPACE_ID, itemId: CUSTOMER_ID, number: 'FC E 0001-00000007',
      amount: '300', currency: 'USD', kind: 'invoice', arcaStatus: null,
    })
    const res = await post({ ...BASE, amount: 1, checks: THREE_CHECKS, invoiceAppliedAmount: 250 })
    expect(res.status).toBe(201)
    const applied = prisma.financeMovement.create.mock.calls.map(c => c[0].data.invoiceAppliedAmount)
    expect(applied).toEqual(['83.33', '83.33', '83.34'])
  })

  it('un solo cheque sigue el camino de siempre, sin paymentGroup', async () => {
    const res = await post({ ...BASE, amount: 100000, check: { number: '001', estimatedCollectionDate: '2026-12-20' } })
    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create).toHaveBeenCalledTimes(1)
    expect(prisma.financeCheck.create.mock.calls[0][0].data).toMatchObject({ number: '001', paymentGroup: null })
  })
})

describe('GET /api/finanzas/checks — cheques del mismo pago', () => {
  it('le suma a cada cheque de un grupo la lista completa del grupo', async () => {
    prisma.financeCheck.findMany
      .mockResolvedValueOnce([
        { id: 1, number: '001', status: 'pending', paymentGroup: 'g1', movement: {} },
        { id: 9, number: '900', status: 'pending', paymentGroup: null, movement: {} },
      ])
      .mockResolvedValueOnce([
        { id: 1, number: '001', status: 'pending', paymentGroup: 'g1', estimatedCollectionDate: new Date('2026-12-20T12:00:00Z'), movement: { amount: '100000', account: { currency: 'ARS' } } },
        { id: 2, number: '002', status: 'credited', paymentGroup: 'g1', estimatedCollectionDate: new Date('2027-01-20T12:00:00Z'), movement: { amount: '50000', account: { currency: 'ARS' } } },
      ])

    const res = await request(app)
      .get('/api/finanzas/checks?status=pending')
      .set('Authorization', authHeader())
      .set('X-Workspace', WORKSPACE_SLUG)

    expect(res.status).toBe(200)
    expect(prisma.financeCheck.findMany.mock.calls[1][0].where).toMatchObject({ workspaceId: WORKSPACE_ID, deletedAt: null, paymentGroup: { in: ['g1'] } })
    expect(res.body[0].paymentGroupChecks.map(c => [c.number, c.status, c.amount])).toEqual([['001', 'pending', '100000'], ['002', 'credited', '50000']])
    expect(res.body[1].paymentGroupChecks).toBeUndefined()
  })
})
