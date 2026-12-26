import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'

const get = vi.fn()
const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: (...a) => post(...a), delete: vi.fn() } }))

import InvoicesTable from '../../components/finanzas/InvoicesTable'

// Zip de facturas en segundo plano (auditoría 8.6): el backend responde 202 y lo
// arma solo; la tabla muestra el progreso, lo baja al terminar y lo deja a mano.
const invoice = {
  id: 1, number: 'FC A 0001-00000001', issueDate: '2026-10-05T12:00:00.000Z', concept: 'Fee',
  amount: '1000', currency: 'ARS', kind: 'invoice', status: 'pending', arcaStatus: 'approved', cae: '123',
  issuerId: null, issuer: null, item: { id: 10, name: 'Pastiza' }, attachments: [],
}
const jsonBlob = obj => new Blob([JSON.stringify(obj)], { type: 'application/json' })

describe('Facturas — zip en segundo plano', () => {
  let assign
  beforeEach(() => {
    vi.useFakeTimers()
    get.mockReset(); post.mockReset()
    assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('muestra el progreso y baja el zip apenas está listo', async () => {
    let polls = 0
    get.mockImplementation(url => {
      if (url === '/finanzas/invoices/exports') return Promise.resolve({ data: { jobs: [] } })
      if (url === '/finanzas/invoices/exports/9') {
        polls++
        return Promise.resolve({ data: { job: polls < 2
          ? { id: 9, status: 'running', total: 1, done: 0 }
          : { id: 9, status: 'completed', total: 1, done: 1, skipped: 0 } } })
      }
      if (url === '/finanzas/invoices/exports/9/download') return Promise.resolve({ data: { url: 'https://r2/firmada' } })
      return Promise.resolve({ data: [] })
    })
    post.mockResolvedValue({ status: 202, data: jsonBlob({ job: { id: 9, status: 'pending', total: 1, done: 0 } }) })

    render(<InvoicesTable invoices={[invoice]} onReload={vi.fn()} />)
    fireEvent.click(screen.getAllByRole('checkbox')[1])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Descargar' })) })

    expect(post).toHaveBeenCalledWith('/finanzas/invoices/download-zip', { ids: [1] }, { responseType: 'blob' })
    expect(screen.getByText(/Armando el zip de 1 factura… 0\/1/)).toBeInTheDocument()

    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    expect(screen.getByText(/Zip de 1 factura listo/)).toBeInTheDocument()
    expect(assign).toHaveBeenCalledWith('https://r2/firmada')
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('un zip que falló muestra el motivo', async () => {
    get.mockImplementation(url => url === '/finanzas/invoices/exports'
      ? Promise.resolve({ data: { jobs: [{ id: 3, status: 'failed', total: 2, done: 2, errorMsg: 'Ninguna tiene PDF oficial.' }] } })
      : Promise.resolve({ data: [] }))
    render(<InvoicesTable invoices={[invoice]} onReload={vi.fn()} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByText('Ninguna tiene PDF oficial.')).toBeInTheDocument()
  })

  it('sin R2 el zip llega en la misma respuesta y se baja como antes', async () => {
    get.mockResolvedValue({ data: { jobs: [] } })
    post.mockResolvedValue({ status: 200, data: new Blob(['zip'], { type: 'application/zip' }) })
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn()
    render(<InvoicesTable invoices={[invoice]} onReload={vi.fn()} />)
    fireEvent.click(screen.getAllByRole('checkbox')[1])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Descargar' })) })
    expect(URL.createObjectURL).toHaveBeenCalled()
    expect(screen.queryByText(/Armando el zip/)).not.toBeInTheDocument()
  })
})
