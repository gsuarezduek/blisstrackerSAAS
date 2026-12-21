/**
 * Actividad: el orden de las secciones y la tarjeta de persona.
 * - Primero las personas (activas → terminaron), después los agentes, al final quienes
 *   no tienen jornada hoy. Antes los agentes iban entre activos y finalizados, y un día
 *   con poca gente quedaban arriba del equipo.
 * - Los agentes de una persona aparecen en su tarjeta como chips con nombre, no como un
 *   contador escrito ("1 de sus agentes en curso").
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, name: 'Gaston' } }) }))
vi.mock('../../components/Navbar', () => ({ default: () => null }))
vi.mock('../../hooks/useRoles', () => ({ default: () => ({ labelFor: r => r, roles: [] }) }))
import api from '../../api/client'
import RealTime from '../../pages/RealTime'

const now = new Date().toISOString()
const gaston = { id: 1, name: 'Gaston', avatar: null, role: 'DIRECCION' }
const cande  = { id: 2, name: 'Cande', avatar: null, role: 'DEV' }

const stats = { completed: 3, pending: 36, blocked: 0, totalMinutes: 241, agentMinutes: 110, agentInProgress: 1 }
const payload = {
  entries: [
    {
      user: gaston,
      workDay: { startedAt: now, endedAt: null },
      currentTask: { id: 9, description: 'Mejorar Actividad', status: 'IN_PROGRESS', startedAt: now, sessions: [], project: { id: 1, name: 'BlissTracker' } },
      stats,
    },
  ],
  notStarted: [cande],
  onLeave: [],
  agents: [
    { key: 'a:1', agent: { id: 1, label: 'MDZ-SEO+WP' }, owner: gaston, currentTasks: [{ id: 50, description: 'Enlazado interno', status: 'IN_PROGRESS', startedAt: now, sessions: [], project: { id: 2, name: 'Mdz' } }], stats: { completedToday: 3, minutesToday: 27 } },
    { key: 'a:2', agent: { id: 2, label: 'GrokBot-Nov' }, owner: gaston, currentTasks: [], stats: { completedToday: 3, minutesToday: 25 } },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue({ data: payload })
})

function mount() {
  render(<MemoryRouter><RealTime /></MemoryRouter>)
}

describe('Actividad', () => {
  test('las personas van antes que los agentes, y "sin jornada" al final', async () => {
    mount()
    await screen.findByText('Activos ahora')
    const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
    expect(headings[0]).toBe('Activos ahora')
    expect(headings[1]).toMatch(/^Agentes de IA/)
    expect(headings[2]).toBe('Sin jornada hoy')
  })

  test('la tarjeta de la persona muestra sus agentes trabajando como chips y el desglose de horas', async () => {
    mount()
    const chip = await screen.findByRole('button', { name: /MDZ-SEO\+WP/ })
    expect(chip).toBeInTheDocument()
    expect(screen.getByText(/Tus agentes ahora/)).toBeInTheDocument()
    expect(screen.queryByText(/de sus agentes en curso/)).toBeNull()
    // 241 + 110 = 351 min = 5h 51m
    expect(screen.getByText('5h 51m')).toBeInTheDocument()
    expect(screen.getByText(/4h 1m propias/)).toBeInTheDocument()
  })

  test('si todos los agentes son de la misma persona, el dueño va una vez en el título', async () => {
    mount()
    const heading = await screen.findByRole('heading', { name: /Agentes de IA/ })
    expect(within(heading).getByText(/de Gaston/)).toBeInTheDocument()
    expect(screen.queryByText(/^de$/)).toBeNull()
  })

  test('el agente en reposo va en la lista compacta y las píldoras concuerdan en número', async () => {
    mount()
    expect(await screen.findByText('En reposo')).toBeInTheDocument()
    expect(screen.getByText('GrokBot-Nov')).toBeInTheDocument()
    expect(screen.getByText('1 activo hoy')).toBeInTheDocument()
    expect(screen.getByText('1 agente trabajando')).toBeInTheDocument()
  })
})
