/**
 * Listado de Proyectos: tarjetas como links reales, tres números en vez de píldoras,
 * última actividad, agentes del equipo, vista de lista recordada y "Limpiar filtros".
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, name: 'Gaston', isAdmin: false } }) }))
vi.mock('../../components/Navbar', () => ({ default: () => null }))
vi.mock('../../components/NewProjectModal', () => ({ default: () => null }))
vi.mock('../../hooks/useStarredProjects', () => ({ notifyProjectStarChanged: vi.fn() }))
import api from '../../api/client'
import Proyectos from '../../pages/Proyectos'

const today = new Date().toISOString()
const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString()

const projects = [
  {
    id: 1, name: 'Mdz Rent A Car', locked: false, starred: false, lastActivityAt: today,
    taskCounts: { IN_PROGRESS: 2, PENDING: 5, PAUSED: 1, BLOCKED: 2, COMPLETED_WEEK: 4 },
    members: [{ user: { id: 1, name: 'Gaston', avatar: null } }],
    agents: [{ agent: { id: 7, label: 'MDZ-SEO+WP' } }],
    services: [{ service: { id: 1, name: 'SEO' } }],
    integrations: [],
  },
  {
    id: 2, name: 'Vieja Cuenta', locked: false, starred: false, lastActivityAt: longAgo,
    taskCounts: { IN_PROGRESS: 0, PENDING: 0, PAUSED: 0, BLOCKED: 0, COMPLETED_WEEK: 0 },
    members: [{ user: { id: 2, name: 'Cande', avatar: null } }], agents: [], services: [], integrations: [],
  },
  { id: 3, name: 'Secreto', locked: true, isPrivate: true, taskCounts: null },
]

// localStorage propio (mismo patrón que channelSwitcherViews): el de este entorno no
// trae clear(), y así cada test arranca sin la vista/orden recordados.
function fakeStorage() {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('localStorage', fakeStorage())
  api.get.mockResolvedValue({ data: projects })
  api.patch.mockResolvedValue({ data: {} })
})

const mount = () => render(<MemoryRouter><Proyectos /></MemoryRouter>)

describe('Proyectos — listado', () => {
  test('cada tarjeta es un link a la ficha (se puede abrir en otra pestaña)', async () => {
    mount()
    const link = await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    expect(link).toHaveAttribute('href', '/proyectos/Mdz%20Rent%20A%20Car')
  })

  test('la tarjeta muestra en curso / abiertas / hechas esta semana y el aviso de bloqueadas', async () => {
    mount()
    const card = await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    expect(within(card).getByText('2 bloqueadas')).toBeInTheDocument()
    expect(within(card).getByText('10')).toBeInTheDocument() // 2 + 5 + 1 + 2 abiertas
    expect(within(card).getByText('hechas esta semana')).toBeInTheDocument()
    expect(within(card).getByText('Actividad hoy')).toBeInTheDocument()
  })

  test('una cuenta quieta se marca "sin movimiento"', async () => {
    mount()
    const card = await screen.findByRole('link', { name: /Vieja Cuenta/ })
    expect(within(card).getByText(/Sin movimiento/)).toBeInTheDocument()
  })

  test('los agentes del equipo aparecen en la tarjeta', async () => {
    mount()
    const card = await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    expect(within(card).getAllByTitle('MDZ-SEO+WP').length).toBeGreaterThan(0)
  })

  test('la estrella no navega y destaca el proyecto', async () => {
    mount()
    const card = await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    fireEvent.click(within(card).getByRole('button', { name: 'Destacar proyecto' }))
    expect(api.patch).toHaveBeenCalledWith('/projects/1/star')
    expect(within(card).getByRole('button', { name: 'Quitar de destacados' })).toBeInTheDocument()
  })

  test('vista de lista: encabezado de columnas y se recuerda', async () => {
    mount()
    await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    fireEvent.click(screen.getByRole('button', { name: 'Ver como lista' }))
    expect(screen.getAllByText('Bloqueadas').length).toBeGreaterThan(0)
    expect(localStorage.getItem('bliss_projects_view')).toBe('list')
  })

  test('sin resultados ofrece limpiar los filtros', async () => {
    mount()
    await screen.findByRole('link', { name: /Mdz Rent A Car/ })
    fireEvent.change(screen.getByPlaceholderText('Buscar proyecto...'), { target: { value: 'zzz' } })
    expect(screen.getByText('Ningún proyecto coincide con los filtros.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    expect(screen.getByRole('link', { name: /Vieja Cuenta/ })).toBeInTheDocument()
  })

  test('los títulos de sección llevan el conteo', async () => {
    mount()
    const h = await screen.findByRole('heading', { name: /Mis proyectos/ })
    expect(h).toHaveTextContent('· 1')
  })
})
