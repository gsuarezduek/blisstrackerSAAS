import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const post = vi.fn()
const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a), get: (...a) => get(...a) } }))

import LoadMovementModal from '../../components/finanzas/LoadMovementModal'

const galicia = { id: 1, name: 'Galicia', currency: 'ARS', active: true, taxes: [] }
const customer = { id: 5, name: 'Cliente Test', tracksAccount: true, categoryId: 2 }
const pendingInvoice = { id: 10, number: 'FC A 0001-00000161', amount: '1000000', collected: '0', kind: 'invoice', arcaStatus: null, currency: 'ARS', issueDate: '2026-11-01' }

// "Registrar cobro de esta factura" desde el detalle del cliente.
function renderCollect() {
  const onSaved = vi.fn()
  const view = render(
    <LoadMovementModal accounts={[galicia]} categories={[]} items={[]} taxes={[]}
      prefill={{ item: customer, invoiceId: 10 }} onClose={vi.fn()} onSaved={onSaved} />
  )
  const amountInput = () => view.container.querySelectorAll('input[type="number"]')[0]
  const withholdingInput = () => screen.getByLabelText('Monto de las retenciones')
  const accountSelect = () => screen.getByRole('option', { name: 'Elegir cuenta…' }).closest('select')
  return { ...view, amountInput, withholdingInput, accountSelect, onSaved }
}

describe('Registrar cobro → Tiene retenciones', () => {
  beforeEach(() => {
    post.mockReset(); post.mockResolvedValue({ data: {} })
    get.mockReset()
    get.mockImplementation(url => Promise.resolve({ data: url === '/finanzas/invoices' ? [pendingInvoice] : [] }))
  })

  it('sugiere lo que falta para saldar la factura y lo manda aparte del monto recibido', async () => {
    const { amountInput, withholdingInput, accountSelect, onSaved } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000000'))

    fireEvent.change(amountInput(), { target: { value: '950000' } })
    fireEvent.click(screen.getByLabelText('Tiene retenciones'))

    expect(withholdingInput().value).toBe('50000')
    expect(screen.getByText(/Monto recibido/)).toBeTruthy()

    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(post).toHaveBeenCalledWith('/finanzas/movements', expect.objectContaining({
      amount: 950000, withholdingAmount: 50000, accountApplication: 'invoice', invoiceId: 10,
    }))
  })

  it('sigue al monto recibido hasta que se edita a mano', async () => {
    const { amountInput, withholdingInput } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000000'))

    fireEvent.click(screen.getByLabelText('Tiene retenciones'))
    expect(withholdingInput().value).toBe('0')

    fireEvent.change(amountInput(), { target: { value: '920000' } })
    expect(withholdingInput().value).toBe('80000')

    fireEvent.change(withholdingInput(), { target: { value: '30000' } })
    fireEvent.change(amountInput(), { target: { value: '900000' } })
    expect(withholdingInput().value).toBe('30000')
    expect(screen.queryByText(/supera el pendiente/)).toBeNull()
  })

  it('destildado no manda retenciones', async () => {
    const { amountInput, accountSelect, onSaved } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000000'))

    fireEvent.click(screen.getByLabelText('Tiene retenciones'))
    fireEvent.change(amountInput(), { target: { value: '950000' } })
    fireEvent.click(screen.getByLabelText('Tiene retenciones'))

    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(post.mock.calls[0][1].withholdingAmount).toBeUndefined()
  })

  it('avisa si lo recibido más lo retenido supera el pendiente', async () => {
    const { amountInput, withholdingInput } = renderCollect()
    await waitFor(() => expect(amountInput().value).toBe('1000000'))

    fireEvent.change(amountInput(), { target: { value: '950000' } })
    fireEvent.click(screen.getByLabelText('Tiene retenciones'))
    fireEvent.change(withholdingInput(), { target: { value: '60000' } })

    expect(screen.getByText(/supera el pendiente de la factura/)).toBeTruthy()
  })
})
