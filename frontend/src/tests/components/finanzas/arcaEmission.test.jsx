/**
 * Emisión contra ARCA sin duplicados (useArcaEmission + NewInvoiceModal).
 * - La clave de idempotencia se genera al abrir el modal y es la misma en cada intento.
 * - Si se pierde la respuesta no dice "No se pudo guardar": verifica por la clave.
 * - Mientras emite o verifica, el modal no se puede cerrar.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
import api from '../../../api/client'
import useArcaEmission from '../../../components/finanzas/useArcaEmission'
import NewInvoiceModal from '../../../components/finanzas/NewInvoiceModal'

const networkError = () => Object.assign(new Error('Network Error'), { response: undefined })
const httpError = (status, error) => ({ response: { status, data: { error } } })
const AUTHORIZED = { id: 77, arcaStatus: 'authorized', number: '0002-00000010', cae: '123', caeExpiresAt: '2027-01-01', attachments: [] }

beforeEach(() => { vi.clearAllMocks() })

describe('useArcaEmission', () => {
  const setup = () => renderHook(() => useArcaEmission({ pollMs: 0, maxPolls: 3 }))

  test('manda la misma clave en cada intento', async () => {
    api.post.mockRejectedValueOnce(httpError(400, 'Cliente requerido')).mockResolvedValueOnce({ data: AUTHORIZED })
    const { result } = setup()
    await act(() => result.current.emit('/finanzas/invoices', { a: 1 }))
    await act(() => result.current.emit('/finanzas/invoices', { a: 1 }))
    const [k1, k2] = api.post.mock.calls.map(c => c[1].idempotencyKey)
    expect(k1).toMatch(/^[0-9a-f-]{36}$/)
    expect(k2).toBe(k1)
  })

  test('error definitivo del backend (4xx): lo devuelve, sin verificar', async () => {
    api.post.mockRejectedValue(httpError(400, 'Este emisor está desactivado'))
    const { result } = setup()
    let out
    await act(async () => { out = await result.current.emit('/x', {}) })
    expect(out).toEqual({ error: 'Este emisor está desactivado' })
    expect(api.get).not.toHaveBeenCalled()
  })

  test('se corta la conexión: consulta por la clave y devuelve la factura que sí se emitió', async () => {
    api.post.mockRejectedValue(networkError())
    api.get.mockResolvedValueOnce({ data: { ...AUTHORIZED, arcaStatus: 'indeterminate', inFlight: true } })
           .mockResolvedValueOnce({ data: { ...AUTHORIZED, inFlight: false } })
    const { result } = setup()
    let out
    await act(async () => { out = await result.current.emit('/finanzas/invoices', {}) })
    const key = api.post.mock.calls[0][1].idempotencyKey
    expect(api.get).toHaveBeenCalledWith(`/finanzas/invoices/by-key/${key}`)
    expect(out.result).toMatchObject({ id: 77, arcaStatus: 'authorized' })
    expect(result.current.phase).toBe('idle')
  })

  test('error 5xx: también es incierto y se verifica', async () => {
    api.post.mockRejectedValue(httpError(502, 'Bad gateway'))
    api.get.mockRejectedValue(httpError(404, 'No hay'))
    const { result } = setup()
    let out
    await act(async () => { out = await result.current.emit('/x', {}) })
    expect(out).toEqual({ notFound: true })
    expect(result.current.phase).toBe('notFound')
  })

  test('sigue en vuelo después de todas las consultas: lo devuelve como pendiente de confirmar', async () => {
    api.post.mockRejectedValue(networkError())
    api.get.mockResolvedValue({ data: { ...AUTHORIZED, arcaStatus: 'indeterminate', inFlight: true } })
    const { result } = setup()
    let out
    await act(async () => { out = await result.current.emit('/x', {}) })
    expect(out.result.arcaStatus).toBe('indeterminate')
    expect(api.get).toHaveBeenCalledTimes(3)
  })

  test('sin conexión en todas las consultas: "unknown"', async () => {
    api.post.mockRejectedValue(networkError())
    api.get.mockRejectedValue(networkError())
    const { result } = setup()
    let out
    await act(async () => { out = await result.current.emit('/x', {}) })
    expect(out).toEqual({ unknown: true })
  })
})

describe('NewInvoiceModal', () => {
  const ITEMS = [{ id: 5, name: 'Acme', tracksAccount: true, active: true, ivaCondition: 'consumidor_final', defaultIssuer: { id: 3 } }]
  const ISSUERS = [{ id: 3, name: 'Bliss SRL', environment: 'production', taxCondition: 'monotributo', address: 'x', grossIncome: 'x', activitiesStartDate: 'x' }]

  function fill() {
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1000' } })
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Fee mensual' } })
  }

  test('se pierde la respuesta: "Estado incierto: verificando", no se puede cerrar, y muestra la factura emitida', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onClose = vi.fn()
    api.post.mockRejectedValue(networkError())
    api.get.mockResolvedValue({ data: { ...AUTHORIZED, inFlight: false } })
    render(<NewInvoiceModal items={ITEMS} issuers={ISSUERS} defaultItemId={5} financeIvaMode="add" onClose={onClose} onSaved={vi.fn()} />)
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar factura' }))

    expect(await screen.findByText('Estado incierto: verificando')).toBeInTheDocument()
    expect(screen.queryByText('No se pudo guardar')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByLabelText('Cerrar'))
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(await screen.findByText(/Factura 0002-00000010 autorizada por ARCA/)).toBeInTheDocument()
    vi.useRealTimers()
  })

  test('factura informativa (sin emisor): no usa la clave ni verifica', async () => {
    api.post.mockResolvedValue({ data: { id: 9, number: 'FC 1', attachments: [] } })
    render(<NewInvoiceModal items={ITEMS} issuers={ISSUERS} defaultItemId={5} financeIvaMode="add" onClose={vi.fn()} onSaved={vi.fn()} />)
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '' } }) // emisor: informativa
    fireEvent.change(screen.getByPlaceholderText('FC A 0001-00000161'), { target: { value: 'FC 1' } })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1000' } })
    fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: 'Fee mensual' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar factura' }))
    expect(await screen.findByText('Factura FC 1 creada.')).toBeInTheDocument()
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('idempotencyKey')
    expect(api.post.mock.calls[0][1].number).toBe('FC 1')
    expect(api.get).not.toHaveBeenCalled()
  })
})
