import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const post = vi.fn()
const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a), get: (...a) => get(...a) } }))

import LoadMovementModal from '../../components/finanzas/LoadMovementModal'
import { checkGroupLabel } from '../../components/finanzas/financeCatalog'

const galicia = { id: 1, name: 'Galicia', currency: 'ARS', active: true, taxes: [] }
const customer = { id: 5, name: 'Cliente Test', tracksAccount: true, categoryId: 2 }
const pendingInvoice = { id: 10, number: 'FC A 0001-00000161', amount: '1000000', collected: '0', kind: 'invoice', arcaStatus: null, currency: 'ARS', issueDate: '2026-11-01' }

function renderCollect() {
  const onSaved = vi.fn()
  const view = render(
    <LoadMovementModal accounts={[galicia]} categories={[]} items={[]} taxes={[]}
      prefill={{ item: customer, invoiceId: 10 }} onClose={vi.fn()} onSaved={onSaved} />
  )
  const generalAmount = () => view.container.querySelectorAll('input[type="number"]')[0]
  const checkBlock = () => view.container.querySelector('.bg-orange-50')
  // Por cheque: [número, fecha, monto?] dentro del bloque naranja.
  const checkInputs = (i) => {
    const numbers = checkBlock().querySelectorAll('input:not([type])')
    const dates = checkBlock().querySelectorAll('input[type="date"]')
    const amounts = checkBlock().querySelectorAll('input[type="number"]')
    return { number: numbers[i], date: dates[i], amount: amounts[i] }
  }
  const accountSelect = () => screen.getByRole('option', { name: 'Elegir cuenta…' }).closest('select')
  return { ...view, generalAmount, checkInputs, accountSelect, onSaved }
}

describe('Cobro con cheque → + Agregar otro cheque', () => {
  beforeEach(() => {
    post.mockReset(); post.mockResolvedValue({ data: [] })
    get.mockReset()
    get.mockImplementation(url => Promise.resolve({ data: url === '/finanzas/invoices' ? [pendingInvoice] : [] }))
  })

  it('un pago en dos cheques se manda como `checks`, con la suma como monto', async () => {
    const { generalAmount, checkInputs, accountSelect, onSaved } = renderCollect()
    await waitFor(() => expect(generalAmount().value).toBe('1000000'))

    fireEvent.click(screen.getByRole('button', { name: 'Cheque' }))
    fireEvent.change(checkInputs(0).number, { target: { value: '001' } })
    fireEvent.change(checkInputs(0).date, { target: { value: '2026-12-20' } })

    fireEvent.click(screen.getByRole('button', { name: '+ Agregar otro cheque' }))
    // El monto ya cargado pasa al primer cheque
    expect(checkInputs(0).amount.value).toBe('1000000')

    fireEvent.change(checkInputs(0).amount, { target: { value: '600000' } })
    fireEvent.change(checkInputs(1).number, { target: { value: '002' } })
    fireEvent.change(checkInputs(1).date, { target: { value: '2027-01-20' } })
    fireEvent.change(checkInputs(1).amount, { target: { value: '400000' } })
    expect(screen.getByText('Suma de los 2 cheques.')).toBeTruthy()

    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const body = post.mock.calls[0][1]
    expect(body).toMatchObject({ amount: 1000000, paymentMethod: 'check', accountApplication: 'invoice', invoiceId: 10 })
    expect(body.check).toBeUndefined()
    expect(body.checks).toEqual([
      { number: '001', estimatedCollectionDate: '2026-12-20', amount: 600000, invoiceNumber: undefined },
      { number: '002', estimatedCollectionDate: '2027-01-20', amount: 400000, invoiceNumber: undefined },
    ])
  })

  it('no guarda si a un cheque le falta el monto, y dice cuál', async () => {
    const { generalAmount, checkInputs, accountSelect } = renderCollect()
    await waitFor(() => expect(generalAmount().value).toBe('1000000'))

    fireEvent.click(screen.getByRole('button', { name: 'Cheque' }))
    fireEvent.change(checkInputs(0).number, { target: { value: '001' } })
    fireEvent.change(checkInputs(0).date, { target: { value: '2026-12-20' } })
    fireEvent.click(screen.getByRole('button', { name: '+ Agregar otro cheque' }))
    fireEvent.change(checkInputs(1).number, { target: { value: '002' } })
    fireEvent.change(checkInputs(1).date, { target: { value: '2027-01-20' } })

    fireEvent.change(accountSelect(), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText(/Faltan datos del cheque 2/)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
  })

  it('al quitar el segundo cheque vuelve a un cheque simple con su monto', async () => {
    const { generalAmount, checkInputs } = renderCollect()
    await waitFor(() => expect(generalAmount().value).toBe('1000000'))

    fireEvent.click(screen.getByRole('button', { name: 'Cheque' }))
    fireEvent.click(screen.getByRole('button', { name: '+ Agregar otro cheque' }))
    fireEvent.change(checkInputs(0).amount, { target: { value: '700000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Quitar cheque 2' }))

    expect(screen.queryByRole('button', { name: /Quitar cheque/ })).toBeNull()
    expect(generalAmount().value).toBe('700000')
  })
})

describe('checkGroupLabel', () => {
  it('dice qué cheque es dentro del pago, o nada si fue solo', () => {
    const group = [{ id: 1 }, { id: 2 }, { id: 3 }]
    expect(checkGroupLabel({ id: 2, paymentGroupChecks: group })).toBe('cheque 2 de 3')
    expect(checkGroupLabel({ id: 9 })).toBeNull()
    expect(checkGroupLabel({ id: 1, paymentGroupChecks: [{ id: 1 }] })).toBeNull()
  })
})
