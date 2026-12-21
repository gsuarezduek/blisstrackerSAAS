jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    featureFlag:     { findUnique: jest.fn() },
    financeMovement: {
      findFirst:  jest.fn(),
      findUnique: jest.fn(),
      create:     jest.fn(),
      update:     jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      findMany:   jest.fn().mockResolvedValue([]), // cobros previos de la factura
    },
    financeItem:        { findFirst: jest.fn() },
    financeCategory:    { findFirst: jest.fn() },
    financeAccount:     { findFirst: jest.fn() },
    financeInvoice:     { findFirst: jest.fn() },
    financeMovementTax: { findMany: jest.fn(), deleteMany: jest.fn() },
    financeExtraPayment:   { update: jest.fn() },
    financeExtra:          { updateMany: jest.fn(), findUnique: jest.fn() },
    financeExtraTeamPayout: { findUnique: jest.fn() },
    financeAuditLog:    { create: jest.fn() },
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
const MOVEMENT_ID    = 50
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

// Un cobro de un cliente cargado "a cuenta" (el caso real: el cliente pagó
// antes de que se emitiera la factura).
function onAccountIncome(overrides = {}) {
  return {
    id: MOVEMENT_ID, workspaceId: WORKSPACE_ID, type: 'income', date: new Date('2026-11-05T12:00:00Z'),
    itemId: CUSTOMER_ID, categoryId: 2, accountId: 3, amount: '100000', note: null,
    sourceMovementId: null, paymentMethod: 'transfer', accountApplication: 'on_account', invoiceId: null,
    item:     { id: CUSTOMER_ID, name: 'Cliente Test', tracksAccount: true },
    category: { id: 2, name: 'Fee mensual', type: 'income' },
    account:  { id: 3, name: 'Galicia', currency: 'ARS' },
    invoice: null, check: null, taxes: [], extraPayment: null,
    ...overrides,
  }
}

function invoice(overrides = {}) {
  return {
    id: INVOICE_ID, workspaceId: WORKSPACE_ID, itemId: CUSTOMER_ID, number: 'FC A 0001-00000161',
    amount: '150000', currency: 'ARS', kind: 'invoice', arcaStatus: null, cae: null,
    issueDate: new Date('2026-11-01T12:00:00Z'), dueDate: new Date('2026-11-11T12:00:00Z'),
    ...overrides,
  }
}

// `resolveMovementFields` relee item/categoría/cuenta del body ya mergeado.
function mockRefs() {
  prisma.financeItem.findFirst.mockResolvedValue({ id: CUSTOMER_ID, name: 'Cliente Test', tracksAccount: true })
  prisma.financeCategory.findFirst.mockResolvedValue({ id: 2, name: 'Fee mensual', type: 'income' })
  prisma.financeAccount.findFirst.mockResolvedValue({ id: 3, name: 'Galicia', currency: 'ARS' })
  prisma.financeMovementTax.findMany.mockResolvedValue([])
  prisma.financeMovement.findMany.mockResolvedValue([])
  prisma.financeExtraTeamPayout.findUnique.mockResolvedValue(null)
  prisma.financeMovement.update.mockResolvedValue({})
  prisma.financeMovement.findUnique.mockResolvedValue(onAccountIncome({ accountApplication: 'invoice', invoiceId: INVOICE_ID }))
}

function patch(body) {
  return request(app)
    .patch(`/api/finanzas/movements/${MOVEMENT_ID}`)
    .set('Authorization', authHeader())
    .set('X-Workspace', WORKSPACE_SLUG)
    .send(body)
}

describe('PATCH /api/finanzas/movements/:id — aplicar un ingreso a una factura', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockAccess()
    mockRefs()
  })

  it('pasa un cobro cargado "a cuenta" a una factura', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice())
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })

    expect(res.status).toBe(200)
    expect(prisma.financeMovement.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: MOVEMENT_ID },
      data: expect.objectContaining({ accountApplication: 'invoice', invoiceId: INVOICE_ID }),
    }))
  })

  it('deja reelegir la MISMA factura sin contar dos veces su propio cobro', async () => {
    // El movimiento ya aplica $100k a una factura de $150k: el pendiente que ve
    // la validación tiene que ser el total (excludeMovementId), no $50k.
    prisma.financeMovement.findFirst.mockResolvedValue(
      onAccountIncome({ accountApplication: 'invoice', invoiceId: INVOICE_ID, invoice: { id: INVOICE_ID, number: 'FC A 0001-00000161' } }),
    )
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice())
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID, amount: 150000 })

    expect(res.status).toBe(200)
    expect(prisma.financeMovement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { not: MOVEMENT_ID } }),
    }))
  })

  it('rechaza un cobro que supera el pendiente de la factura', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice())
    prisma.financeMovement.findMany.mockResolvedValue([{ amount: '120000', withholdingAmount: null }])

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/supera el saldo pendiente/i)
    expect(prisma.financeMovement.update).not.toHaveBeenCalled()
  })

  it('no deja aplicar un cobro a una nota de crédito ni a una factura rechazada por ARCA', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeMovement.findMany.mockResolvedValue([])

    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ kind: 'credit_note' }))
    const note = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })
    expect(note.status).toBe(400)
    expect(note.body.error).toMatch(/nota de cr[ée]dito/i)

    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ arcaStatus: 'rejected' }))
    const rejected = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })
    expect(rejected.status).toBe(400)
    expect(rejected.body.error).toMatch(/rechaz/i)

    expect(prisma.financeMovement.update).not.toHaveBeenCalled()
  })

  it('no deja imputar un cobro a una factura anulada por una nota de crédito', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeMovement.findMany.mockResolvedValue([])
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({
      arcaStatus: 'authorized', cae: '123',
      corrections: [{ kind: 'credit_note', arcaStatus: 'authorized', amount: '150000' }],
    }))

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/anulada/i)
    expect(prisma.financeMovement.update).not.toHaveBeenCalled()
  })

  it('una nota de crédito rechazada por ARCA no anula la factura', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeMovement.findMany.mockResolvedValue([])
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({
      corrections: [{ kind: 'credit_note', arcaStatus: 'rejected', amount: '150000' }],
    }))

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })
    expect(res.status).toBe(200)
  })

  it('un cobro que ya estaba en la factura antes de la NC se sigue pudiendo editar', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(
      onAccountIncome({ accountApplication: 'invoice', invoiceId: INVOICE_ID, invoice: { id: INVOICE_ID, number: 'FC A 0001-00000161' } }),
    )
    prisma.financeMovement.findMany.mockResolvedValue([])
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({
      corrections: [{ kind: 'credit_note', arcaStatus: 'authorized', amount: '150000' }],
    }))

    const res = await patch({ note: 'corrijo la nota' })
    expect(res.status).toBe(200)
  })

  it('desvincula la cuota del extra cuando el cobro deja de ser "a cuenta"', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome({ extraPayment: { id: 77, extraId: 9 } }))
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice())
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })

    expect(res.status).toBe(200)
    expect(prisma.financeExtraPayment.update).toHaveBeenCalledWith({ where: { id: 77 }, data: { movementId: null } })
    expect(prisma.financeExtra.updateMany).toHaveBeenCalledWith({
      where: { id: 9, status: 'collected' }, data: { status: 'finished' },
    })
  })

  it('conserva la cuota del extra si el cobro sigue "a cuenta"', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome({ extraPayment: { id: 77, extraId: 9 } }))

    const res = await patch({ amount: 120000 })

    expect(res.status).toBe(200)
    expect(prisma.financeExtraPayment.update).not.toHaveBeenCalled()
  })

  it('registra el cambio en el historial como "Aplicado a"', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice())
    prisma.financeMovement.findMany.mockResolvedValue([])

    await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })

    const logged = prisma.financeAuditLog.create.mock.calls[0][0].data
    expect(logged.summary).toMatch(/Aplicado a/i)
    expect(logged.summary).toMatch(/FC A 0001-00000161/)
  })
})

// Retenciones: el cliente paga menos porque retiene impuestos que paga al
// fisco a nuestro nombre. Lo retenido no entra a la cuenta (`amount` es solo
// lo recibido) pero cancela la factura junto con lo cobrado.
describe('Retenciones en un cobro de un cliente', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockAccess()
    mockRefs()
    prisma.financeMovement.create.mockResolvedValue({ id: MOVEMENT_ID, date: new Date('2026-11-05T12:00:00Z'), itemId: CUSTOMER_ID })
  })

  function post(body) {
    return request(app)
      .post('/api/finanzas/movements')
      .set('Authorization', authHeader())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({
        type: 'income', date: '2026-11-05', itemId: CUSTOMER_ID, categoryId: 2, accountId: 3,
        paymentMethod: 'transfer', accountApplication: 'invoice', invoiceId: INVOICE_ID, ...body,
      })
  }

  it('guarda lo recibido como monto y lo retenido aparte, saldando la factura', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await post({ amount: 950000, withholdingAmount: 50000 })

    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: '950000', withholdingAmount: '50000', invoiceId: INVOICE_ID }),
    })
  })

  it('rechaza si lo recibido más lo retenido supera el pendiente', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await post({ amount: 950000, withholdingAmount: 60000 })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/retenciones supera el saldo pendiente/i)
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('las retenciones de cobros anteriores también descuentan del pendiente', async () => {
    // Factura de $1M con un cobro previo de $450k + $50k retenidos: quedan $500k.
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    prisma.financeMovement.findMany.mockResolvedValue([{ amount: '450000', withholdingAmount: '50000' }])

    const over = await post({ amount: 500001 })
    expect(over.status).toBe(400)

    const exact = await post({ amount: 475000, withholdingAmount: 25000 })
    expect(exact.status).toBe(201)
  })

  it('0 retenciones se guarda como sin retenciones', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await post({ amount: 1000000, withholdingAmount: 0 })

    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create.mock.calls[0][0].data.withholdingAmount).toBeNull()
  })

  it('rechaza retenciones negativas', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    prisma.financeMovement.findMany.mockResolvedValue([])

    const res = await post({ amount: 900000, withholdingAmount: -5 })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/retenciones inv[aá]lido/i)
  })

  it('no acepta retenciones en un cobro que no afecta la cuenta del cliente', async () => {
    const res = await post({ amount: 900000, withholdingAmount: 50000, accountApplication: 'no_effect', invoiceId: undefined })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/retenciones solo van/i)
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('acepta retenciones en un cobro a cuenta', async () => {
    const res = await post({ amount: 900000, withholdingAmount: 50000, accountApplication: 'on_account', invoiceId: undefined })

    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create.mock.calls[0][0].data.withholdingAmount).toBe('50000')
  })

  it('editar: conserva las retenciones si no se mandan y las borra con null', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome({ withholdingAmount: '5000' }))

    await patch({ amount: 95000 })
    expect(prisma.financeMovement.update.mock.calls[0][0].data.withholdingAmount).toBe('5000')

    prisma.financeMovement.update.mockClear()
    await patch({ withholdingAmount: null })
    expect(prisma.financeMovement.update.mock.calls[0][0].data.withholdingAmount).toBeNull()
  })

  it('editar: registra el cambio de retenciones en el historial', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome())

    await patch({ withholdingAmount: 5000 })

    const logged = prisma.financeAuditLog.create.mock.calls[0][0].data
    expect(logged.summary).toMatch(/retenciones: — → \$ 5\.000,00/i)
  })
})

// Cobro en otra moneda que la factura (ej. factura en USD cobrada en pesos):
// se carga cuánto cancela, en la moneda de la factura, con la cotización del
// día. Antes se sumaban los pesos a la deuda en dólares tal cual.
describe('Cobro en otra moneda que la factura', () => {
  const USD_INVOICE = { amount: '1500', currency: 'USD' }

  beforeEach(() => {
    jest.clearAllMocks()
    mockAccess()
    mockRefs() // la cuenta 3 es en ARS
    prisma.financeMovement.create.mockResolvedValue({ id: MOVEMENT_ID, date: new Date('2026-11-05T12:00:00Z'), itemId: CUSTOMER_ID })
  })

  function post(body) {
    return request(app)
      .post('/api/finanzas/movements')
      .set('Authorization', authHeader())
      .set('X-Workspace', WORKSPACE_SLUG)
      .send({
        type: 'income', date: '2026-11-05', itemId: CUSTOMER_ID, categoryId: 2, accountId: 3,
        paymentMethod: 'transfer', accountApplication: 'invoice', invoiceId: INVOICE_ID, ...body,
      })
  }

  it('sin la conversión: 400 y no crea nada', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice(USD_INVOICE))
    const res = await post({ amount: 1200000 })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/factura es en USD y la cuenta en ARS/)
    expect(prisma.financeMovement.create).not.toHaveBeenCalled()
  })

  it('con la conversión: guarda lo recibido en pesos y lo que cancela en dólares, redondeado a centavos', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice(USD_INVOICE))
    const res = await post({ amount: 950000, invoiceAppliedAmount: 791.666666 })
    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create.mock.calls[0][0].data).toMatchObject({ amount: '950000', invoiceAppliedAmount: '791.67', invoiceId: INVOICE_ID })
  })

  it('el tope es el pendiente en la moneda de la factura, contando lo convertido de cobros anteriores', async () => {
    // Factura de USD 1.500 con un cobro previo en pesos que canceló USD 1.000: quedan USD 500.
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice(USD_INVOICE))
    prisma.financeMovement.findMany.mockResolvedValue([{ amount: '1200000', withholdingAmount: null, invoiceAppliedAmount: '1000' }])

    const over = await post({ amount: 600000, invoiceAppliedAmount: 500.01 })
    expect(over.status).toBe(400)
    expect(over.body.error).toMatch(/USD 500/)

    const exact = await post({ amount: 600000, invoiceAppliedAmount: 500 })
    expect(exact.status).toBe(201)
  })

  it('misma moneda: la conversión que llegue se ignora', async () => {
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice({ amount: '1000000' }))
    const res = await post({ amount: 100000, invoiceAppliedAmount: 80 })
    expect(res.status).toBe(201)
    expect(prisma.financeMovement.create.mock.calls[0][0].data.invoiceAppliedAmount).toBeNull()
  })

  it('editar: imputar a la factura en dólares un cobro en pesos que estaba "a cuenta"', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome({ amount: '1200000' }))
    prisma.financeInvoice.findFirst.mockResolvedValue(invoice(USD_INVOICE))

    const missing = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID })
    expect(missing.status).toBe(400)

    const res = await patch({ accountApplication: 'invoice', invoiceId: INVOICE_ID, invoiceAppliedAmount: 1000 })
    expect(res.status).toBe(200)
    expect(prisma.financeMovement.update.mock.calls[0][0].data).toMatchObject({ invoiceId: INVOICE_ID, invoiceAppliedAmount: '1000' })
    expect(prisma.financeAuditLog.create.mock.calls[0][0].data.summary).toMatch(/cancela de la factura/i)
  })

  it('editar: volver a "a cuenta" borra la conversión', async () => {
    prisma.financeMovement.findFirst.mockResolvedValue(onAccountIncome({
      amount: '1200000', accountApplication: 'invoice', invoiceId: INVOICE_ID, invoiceAppliedAmount: '1000',
      invoice: { id: INVOICE_ID, number: 'FC A 0001-00000161', currency: 'USD' },
    }))
    const res = await patch({ accountApplication: 'on_account', invoiceId: null })
    expect(res.status).toBe(200)
    expect(prisma.financeMovement.update.mock.calls[0][0].data.invoiceAppliedAmount).toBeNull()
  })
})
