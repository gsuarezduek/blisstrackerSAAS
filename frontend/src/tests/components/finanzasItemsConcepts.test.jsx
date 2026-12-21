import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const get = vi.fn()
const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: (...a) => post(...a), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

import FinanzasConfiguracion, { itemUsageLabel } from '../../components/finanzas/FinanzasConfiguracion'
import NewInvoiceModal from '../../components/finanzas/NewInvoiceModal'
import { joinConcepts } from '../../components/finanzas/InvoiceConceptsField'

const categories = [
  { id: 1, name: 'Abonos', type: 'income', active: true },
  { id: 2, name: 'Alquiler', type: 'expense', active: true },
]
const items = [
  { id: 10, name: 'ACME', tracksAccount: true, active: true, category: categories[0] },
  { id: 11, name: 'Oficina', tracksAccount: false, active: true, category: categories[1] },
  { id: 12, name: 'Viejo SA', tracksAccount: true, active: false, category: categories[0] },
]

describe('Configuración → Items', () => {
  beforeEach(() => {
    get.mockReset(); post.mockReset()
    get.mockImplementation(url => Promise.resolve({ data: url === '/finanzas/items' ? items : url === '/finanzas/categories' ? categories : [] }))
  })

  it('oculta los inactivos hasta pedirlos y separa "Cliente" de "Activo"', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    expect(screen.queryByText('Viejo SA')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Mostrar inactivos \(1\)/))
    expect(screen.getByText('Viejo SA')).toBeInTheDocument()
    expect(screen.getByText('Inactivo')).toBeInTheDocument()
  })

  it('separa Ingresos y Egresos en pestañas, con el conteo de cada una', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    expect(screen.getByRole('tab', { name: /Ingresos \(1\)/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText('Oficina')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /Egresos \(1\)/ }))
    expect(screen.getByText('Oficina')).toBeInTheDocument()
    expect(screen.queryByText('ACME')).toBeNull()
  })

  it('si la búsqueda solo encuentra en la otra pestaña, ofrece ir a verla', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    fireEvent.change(screen.getByPlaceholderText('Buscar item…'), { target: { value: 'ofi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ver 1 en Egresos' }))
    expect(screen.getByText('Oficina')).toBeInTheDocument()
  })

  it('filtra por clientes', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    fireEvent.click(screen.getByRole('button', { name: 'Clientes' }))
    expect(screen.queryByText('Oficina')).toBeNull()
    expect(screen.getByText('ACME')).toBeInTheDocument()
  })

  it('"Cliente" arranca marcado y se desmarca solo con una categoría de egreso', async () => {
    post.mockResolvedValue({ data: {} })
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    fireEvent.click(screen.getByRole('button', { name: /Nuevo item/ }))
    const cliente = screen.getByLabelText('Cliente')
    expect(cliente).toBeChecked()
    fireEvent.change(screen.getByDisplayValue('Categoría habitual…'), { target: { value: '2' } })
    expect(cliente).not.toBeChecked()
    const nameInput = screen.getByPlaceholderText('Nombre')
    fireEvent.change(nameInput, { target: { value: 'Luz' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() => expect(post).toHaveBeenCalledWith('/finanzas/items', { name: 'Luz', categoryId: 2, tracksAccount: false }))
  })

  it('si se tocó a mano, la categoría no lo pisa', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    fireEvent.click(screen.getByRole('button', { name: /Nuevo item/ }))
    const cliente = screen.getByLabelText('Cliente')
    fireEvent.click(cliente) // lo desmarca a mano
    fireEvent.change(screen.getByDisplayValue('Categoría habitual…'), { target: { value: '1' } })
    expect(cliente).not.toBeChecked()
  })
})

describe('Configuración → uso de cada item y secciones plegables', () => {
  beforeEach(() => {
    get.mockReset()
    // localStorage en memoria: el del entorno de tests no es confiable.
    const store = new Map()
    vi.stubGlobal('localStorage', { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() })
    get.mockImplementation(url => Promise.resolve({ data:
      url === '/finanzas/items' ? items
      : url === '/finanzas/taxes' ? [{ id: 5, name: 'Ley 25.413', percentage: 0.6, active: true, appliesTo: 'both', baseType: 'amount' }]
      : url === '/finanzas/audit' ? []
      : [] }))
  })

  it('itemUsageLabel', () => {
    expect(itemUsageLabel({ _count: { movements: 12, invoices: 1 } })).toBe('12 movimientos · 1 factura')
    expect(itemUsageLabel({ _count: { movements: 0, invoices: 0 } })).toBe('Sin uso')
    expect(itemUsageLabel({})).toBe('—')
  })

  it('pide los items con sus conteos', async () => {
    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    expect(get).toHaveBeenCalledWith('/finanzas/items', { params: { withCounts: 'true' } })
  })

  it('impuestos, emisores e historial arrancan plegados; el historial se pide recién al abrirlo y se recuerda', async () => {
    const { unmount } = render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    expect(screen.getByText('· 1 impuesto')).toBeInTheDocument()
    expect(screen.queryByText('Ley 25.413')).toBeNull()
    expect(get).not.toHaveBeenCalledWith('/finanzas/audit', expect.anything())

    fireEvent.click(screen.getByRole('button', { name: /Historial/ }))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/finanzas/audit', expect.anything()))
    fireEvent.click(screen.getByRole('button', { name: /Catálogo de impuestos/ }))
    expect(screen.getByText('Ley 25.413')).toBeInTheDocument()
    unmount()

    render(<FinanzasConfiguracion onBack={vi.fn()} />)
    await screen.findByText('ACME')
    expect(screen.getByText('Ley 25.413')).toBeInTheDocument()
  })
})

describe('Factura: varios conceptos', () => {
  it('joinConcepts une con salto de línea y descarta los vacíos', () => {
    expect(joinConcepts([' Abono enero ', '', '  ', 'Extra diseño'])).toBe('Abono enero\nExtra diseño')
  })

  it('"Agregar concepto" suma un textarea y se guardan todos juntos', async () => {
    post.mockReset()
    post.mockResolvedValue({ data: { id: 1, number: '1', attachments: [] } })
    render(<NewInvoiceModal items={[items[0]]} issuers={[]} defaultItemId={10} onClose={vi.fn()} onSaved={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Concepto 1'), { target: { value: 'Abono enero' } })
    fireEvent.click(screen.getByRole('button', { name: /Agregar concepto/ }))
    fireEvent.change(screen.getByLabelText('Concepto 2'), { target: { value: 'Extra diseño' } })
    fireEvent.change(screen.getByPlaceholderText('FC A 0001-00000161'), { target: { value: '0001-1' } })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar factura' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/finanzas/invoices', expect.objectContaining({ concept: 'Abono enero\nExtra diseño', amount: 1000 })))
  })
})
