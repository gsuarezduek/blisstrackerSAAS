jest.mock('../../src/lib/prisma', () => ({}))

const { computeInvoiceStatus } = require('../../src/controllers/finanzas/_shared')
const { toDecimal } = require('../../src/lib/financeMoney')

// Una factura anulada por nota de crédito no se le debe a nadie: tiene que
// salir "Anulada", no "Pendiente"/"Vencida" (el saldo del cliente ya la
// descontaba, pero el estado no se enteraba y aparecía en Pendientes).
const PAST = new Date('2020-01-01T12:00:00Z')
const FUTURE = new Date('2099-01-01T12:00:00Z')
const nc = (over = {}) => ({ kind: 'credit_note', arcaStatus: 'authorized', amount: '1000', ...over })
const inv = (over = {}) => ({ kind: 'invoice', arcaStatus: 'authorized', amount: '1000', dueDate: PAST, corrections: [], ...over })

describe('computeInvoiceStatus con notas de crédito', () => {
  it('una factura vencida con NC queda anulada', () => {
    expect(computeInvoiceStatus(inv({ corrections: [nc()] }), toDecimal(0))).toBe('cancelled')
  })

  it('anulada aunque se haya cobrado algo antes de la NC', () => {
    expect(computeInvoiceStatus(inv({ corrections: [nc()] }), toDecimal(1000))).toBe('cancelled')
  })

  it('una NC pendiente de confirmar con ARCA también la anula (igual que el saldo)', () => {
    expect(computeInvoiceStatus(inv({ corrections: [nc({ arcaStatus: 'indeterminate' })] }), toDecimal(0))).toBe('cancelled')
  })

  it('una NC rechazada por ARCA o una ND no la anulan', () => {
    expect(computeInvoiceStatus(inv({ corrections: [nc({ arcaStatus: 'rejected' })] }), toDecimal(0))).toBe('overdue')
    expect(computeInvoiceStatus(inv({ dueDate: FUTURE, corrections: [{ kind: 'debit_note', arcaStatus: 'authorized', amount: '1000' }] }), toDecimal(0))).toBe('pending')
  })

  it('una NC parcial descuenta del pendiente', () => {
    expect(computeInvoiceStatus(inv({ corrections: [nc({ amount: '400' })] }), toDecimal(600))).toBe('paid')
    expect(computeInvoiceStatus(inv({ corrections: [nc({ amount: '400' })] }), toDecimal(100))).toBe('partial')
  })

  it('sin correcciones cargadas se comporta como antes', () => {
    expect(computeInvoiceStatus(inv({ corrections: undefined }), toDecimal(0))).toBe('overdue')
    expect(computeInvoiceStatus(inv({ corrections: undefined }), toDecimal(1000))).toBe('paid')
  })

  it('la nota misma sigue mostrando su tipo', () => {
    expect(computeInvoiceStatus(nc(), toDecimal(0))).toBe('credit_note')
  })
})
