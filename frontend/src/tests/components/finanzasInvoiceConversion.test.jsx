import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const post = vi.fn()
const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a), get: (...a) => get(...a) } }))

import LoadMovementModal from '../../components/finanzas/LoadMovementModal'
import { conversionPair, convertToInvoice, rateFrom } from '../../components/finanzas/InvoiceConversionField'
import { totalsByCurrency } from '../../components/finanzas/CustomersTab'

// Cobro en otra moneda que la factura: factura en USD cobrada en pesos. Antes
// se sumaban los pesos a la deuda en dólares; ahora se carga la cotización y
// se manda cuánto cancela en la moneda de la factura.
describe('cotización: helpers', () => {
  it('escribe la cotización con la moneda más fuerte de base', () => {
    expect(conversionPair('ARS', 'USD')).toEqual({ base: 'USD', quote: 'ARS' })
    expect(conversionPair('USD', 'ARS')).toEqual({ base: 'USD', quote: 'ARS' })
  })

  it('convierte en las dos direcciones y redondea a centavos', () => {
    expect(convertToInvoice(950000, 1200, 'ARS', 'USD')).toBe(791.67) // pesos → factura en dólares
    expect(convertToInvoice(100, 1200, 'USD', 'ARS')).toBe(120000)    // dólares → factura en pesos
    expect(convertToInvoice(950000, '', 'ARS', 'USD')).toBeNull()
  })

  it('recupera la cotización de un cobro guardado', () => {
    expect(rateFrom(1200000, 1000, 'ARS', 'USD')).toBe('1200')
    expect(rateFrom(100, 120000, 'USD', 'ARS')).toBe('1200')
  })
})

describe('totales de Clientes por moneda', () => {
  it('no suma pesos con dólares y siempre muestra pesos primero', () => {
    const totals = totalsByCurrency([
      { balances: [{ currency: 'USD', saldo: '900', status: 'overdue' }] },
      { balances: [{ currency: 'ARS', saldo: '300000', status: 'pending' }, { currency: 'USD', saldo: '100', status: 'pending' }] },
    ])
    expect(totals).toEqual([
      { currency: 'ARS', toCollect: 300000, overdue: 0 },
      { currency: 'USD', toCollect: 1000, overdue: 900 },
    ])
  })
})

const pesos = { id: 1, name: 'Galicia', currency: 'ARS', active: true, taxes: [] }
const customer = { id: 5, name: 'Cliente Test', tracksAccount: true, categoryId: 2 }
const usdInvoice = { id: 10, number: 'FC E 0001-00000007', amount: '1000', collected: '0', kind: 'invoice', arcaStatus: null, currency: 'USD', issueDate: '2026-11-01' }

function renderCollect() {
  const onSaved = vi.fn()
  const view = render(
    <LoadMovementModal accounts={[pesos]} categories={[]} items={[]} taxes={[]}
      prefill={{ item: customer, invoiceId: 10 }} onClose={vi.fn()} onSaved={onSaved} />
  )
  const amountInput = () => view.container.querySelectorAll('input[type="number"]')[0]
  const accountSelect = () => screen.getByRole('option', { name: 'Elegir cuenta…' }).closest('select')
  return { ...view, amountInput, accountSelect, onSaved }
}

describe('Registrar cobro de una factura en otra moneda', () => {
  beforeEach(() => {
    post.mockReset(); post.mockResolvedValue({ data: {} })
    get.mockReset()
    get.mockImplementation(url => Promise.resolve({ data: url === '/finanzas/invoices' ? [usdInvoice] : [] }))
  })

  it('pide la cotización, muestra cuánto cancela y lo manda', async () => {
    const { amountInput, accountSelect, onSaved } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000'))
    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.change(amountInput(), { target: { value: '950000' } })

    // Sin cotización no se guarda.
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/Cargá la cotización: la factura es en USD/)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Cotización'), { target: { value: '1200' } })
    expect(screen.getByText(/1 USD =/)).toBeTruthy()
    expect(screen.getByText(/Cancela US\$ 791,67 de la factura/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(post).toHaveBeenCalledWith('/finanzas/movements', expect.objectContaining({
      amount: 950000, accountId: 1, accountApplication: 'invoice', invoiceId: 10, invoiceAppliedAmount: 791.67,
    }))
  })

  it('avisa si lo convertido supera el pendiente de la factura', async () => {
    const { amountInput, accountSelect } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000'))
    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.change(amountInput(), { target: { value: '1300000' } })
    fireEvent.change(screen.getByLabelText('Cotización'), { target: { value: '1200' } })
    expect(screen.getByText(/supera el pendiente/)).toBeTruthy()
  })

  it('en la misma moneda no aparece', async () => {
    get.mockImplementation(url => Promise.resolve({ data: url === '/finanzas/invoices' ? [{ ...usdInvoice, currency: 'ARS', amount: '1000000' }] : [] }))
    const { amountInput, accountSelect } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000000'))
    fireEvent.change(accountSelect(), { target: { value: '1' } })
    expect(screen.queryByLabelText('Cotización')).toBeNull()
  })
})
