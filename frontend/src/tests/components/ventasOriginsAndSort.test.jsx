/**
 * Ventas: orígenes propios del workspace (Configuración → Orígenes y los selects
 * que los usan) y orden de la tabla de leads haciendo click en los títulos.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))
import api from '../../api/client'
import { LeadOriginsProvider } from '../../components/ventas/LeadOriginsContext'
import ConfiguracionOrigenes from '../../components/ventas/ConfiguracionOrigenes'
import DashboardTab from '../../components/ventas/DashboardTab'
import { sortLeadsByColumn, nextSort, LEAD_COLUMNS } from '../../components/ventas/leadTableSort'
import { LEAD_ORIGINS } from '../../components/ventas/salesCatalog'

const BASE = LEAD_ORIGINS.map(o => ({ ...o, custom: false, leadCount: 0 }))
const WITH_GROK = [...BASE, { key: 'c_grok', label: 'Grok', custom: true, leadCount: 2 }]

function lead(id, over = {}) {
  return { id, status: 'prospecto', origin: null, company: { name: `Empresa ${id}` }, lastActivityAt: `2026-12-0${id}T12:00:00Z`, whatsapp: { connected: false }, ...over }
}

beforeEach(() => vi.clearAllMocks())

describe('sortLeadsByColumn', () => {
  const leads = [
    lead(1, { company: { name: 'bodevia' }, estimatedValue: 100, status: 'propuesta', owner: { name: 'Josefina' } }),
    lead(2, { company: { name: 'Aguilera' }, estimatedValue: null, status: 'prospecto', nextContactAt: '2026-12-30' }),
    lead(3, { company: { name: 'Cina Cina' }, estimatedValue: 500, status: 'reunion', owner: { name: 'Gaston' }, nextContactAt: '2026-12-26', origin: 'c_grok' }),
  ]
  const ids = (sort, label) => sortLeadsByColumn(leads, sort, label).map(l => l.id)

  test('texto sin distinguir mayúsculas, en los dos sentidos', () => {
    expect(ids({ key: 'company', dir: 'asc' })).toEqual([2, 1, 3])
    expect(ids({ key: 'company', dir: 'desc' })).toEqual([3, 1, 2])
  })

  test('estado por el orden del pipeline, no alfabético', () => {
    expect(ids({ key: 'status', dir: 'asc' })).toEqual([2, 3, 1])
  })

  test('lo vacío queda al final en los dos sentidos', () => {
    expect(ids({ key: 'value', dir: 'desc' })).toEqual([3, 1, 2])
    expect(ids({ key: 'value', dir: 'asc' })).toEqual([1, 3, 2])
    expect(ids({ key: 'owner', dir: 'asc' })).toEqual([3, 1, 2])
    expect(ids({ key: 'nextContact', dir: 'asc' })).toEqual([3, 2, 1])
  })

  test('origen ordena por el nombre que se ve, incluidos los propios', () => {
    const label = k => ({ c_grok: 'Grok', email: 'Email' })[k] || k
    const withEmail = [...leads.slice(0, 2), { ...leads[0], id: 4, origin: 'email' }, leads[2]]
    expect(sortLeadsByColumn(withEmail, { key: 'origin', dir: 'asc' }, label).map(l => l.id)).toEqual([4, 3, 2, 1])
  })

  test('primer click en su sentido natural, el segundo lo invierte', () => {
    const value = LEAD_COLUMNS.find(c => c.key === 'value')
    const s1 = nextSort(null, value)
    expect(s1).toEqual({ key: 'value', dir: 'desc' })
    expect(nextSort(s1, value)).toEqual({ key: 'value', dir: 'asc' })
    expect(nextSort(s1, LEAD_COLUMNS[0])).toEqual({ key: 'company', dir: 'asc' })
  })
})

describe('DashboardTab: orden por columna y orígenes propios', () => {
  beforeEach(() => {
    api.get.mockImplementation((url) => {
      if (url === '/ventas/origins') return Promise.resolve({ data: WITH_GROK })
      if (url === '/ventas/dashboard') return Promise.resolve({ data: { cards: {}, actionsToday: [], actionsOverdue: [] } })
      if (url.startsWith('/ventas/leads')) {
        return Promise.resolve({ data: [
          lead(1, { company: { name: 'Bodevia' }, origin: 'c_grok' }),
          lead(2, { company: { name: 'Aguilera' }, origin: 'sitio_web' }),
        ] })
      }
      return Promise.reject(new Error(url))
    })
  })

  function renderDash() {
    return render(<LeadOriginsProvider><DashboardTab team={[]} onOpenLead={() => {}} /></LeadOriginsProvider>)
  }
  const companyCells = () => screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0].textContent)

  test('click en un título ordena, y el select vuelve al orden de siempre', async () => {
    renderDash()
    await screen.findByText('Bodevia')
    // Default: más reciente primero (Aguilera, lead 2).
    expect(companyCells()).toEqual(['Aguilera', 'Bodevia'])

    fireEvent.click(screen.getByRole('button', { name: /Empresa \/ Oportunidad/ }))
    expect(companyCells()).toEqual(['Aguilera', 'Bodevia'])
    expect(screen.getByRole('columnheader', { name: /Empresa/ })).toHaveAttribute('aria-sort', 'ascending')

    fireEvent.click(screen.getByRole('button', { name: /Empresa \/ Oportunidad/ }))
    expect(companyCells()).toEqual(['Bodevia', 'Aguilera'])
    expect(screen.getByRole('columnheader', { name: /Empresa/ })).toHaveAttribute('aria-sort', 'descending')

    fireEvent.change(screen.getByDisplayValue(/Columna: Empresa/), { target: { value: 'recent' } })
    expect(companyCells()).toEqual(['Aguilera', 'Bodevia'])
    expect(screen.getByRole('columnheader', { name: /Empresa/ })).toHaveAttribute('aria-sort', 'none')
  })

  test('muestra el nombre del origen propio y lo ofrece en el filtro', async () => {
    renderDash()
    await waitFor(() => expect(screen.getAllByText('Grok').length).toBeGreaterThan(0))
    expect(screen.getByRole('option', { name: 'Grok' })).toBeInTheDocument()
  })
})

describe('ConfiguracionOrigenes', () => {
  function renderConfig() {
    return render(<LeadOriginsProvider><ConfiguracionOrigenes /></LeadOriginsProvider>)
  }

  test('agrega un origen y lo lista con su cantidad de leads', async () => {
    api.get.mockResolvedValue({ data: WITH_GROK })
    api.post.mockResolvedValue({ data: [...WITH_GROK, { key: 'c_claude_duet', label: 'Claude Duet', custom: true, leadCount: 0 }] })
    renderConfig()
    expect(await screen.findByText('Grok')).toBeInTheDocument()
    expect(screen.getByText('2 leads')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(/Nombre del origen/), { target: { value: 'Claude Duet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(await screen.findByText('Claude Duet')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/ventas/origins', { label: 'Claude Duet' })
    expect(screen.getByPlaceholderText(/Nombre del origen/)).toHaveValue('')
  })

  test('no deja borrar uno en uso; renombrar llama al endpoint', async () => {
    api.get.mockResolvedValue({ data: WITH_GROK })
    api.patch.mockResolvedValue({ data: [...BASE, { key: 'c_grok', label: 'Grok (xAI)', custom: true, leadCount: 2 }] })
    renderConfig()
    await screen.findByText('Grok')
    expect(screen.getByRole('button', { name: 'Borrar' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Renombrar' }))
    fireEvent.change(screen.getByDisplayValue('Grok'), { target: { value: 'Grok (xAI)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('Grok (xAI)')).toBeInTheDocument()
    expect(api.patch).toHaveBeenCalledWith('/ventas/origins/c_grok', { label: 'Grok (xAI)' })
  })

  test('muestra el error del backend', async () => {
    api.get.mockResolvedValue({ data: WITH_GROK })
    api.post.mockRejectedValue({ response: { data: { error: 'Ya existe un origen con ese nombre' } } })
    renderConfig()
    await screen.findByText('Grok')
    fireEvent.change(screen.getByPlaceholderText(/Nombre del origen/), { target: { value: 'grok' } })
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }))
    expect(await screen.findByText('Ya existe un origen con ese nombre')).toBeInTheDocument()
  })
})
