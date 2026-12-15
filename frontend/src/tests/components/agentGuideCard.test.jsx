import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

import AgentGuideCard from '../../components/preferences/AgentGuideCard'

const guide = {
  instructions: 'Estás conectado a BlissTracker. Llamá a `bliss_guide` primero.',
  sections: [
    { key: 'tareas', label: 'Tareas y jornada', text: '## Tareas sin duplicados (obligatorio)\n1. **Buscá antes de crear.**' },
    { key: 'limites', label: 'Lo que no está disponible', text: '## Lo que hoy NO está disponible por MCP\n- Chat interno' },
  ],
  toolCount: 2,
}

function renderCard() {
  return render(<MemoryRouter><AgentGuideCard /></MemoryRouter>)
}

describe('AgentGuideCard', () => {
  beforeEach(() => {
    get.mockReset()
    get.mockResolvedValue({ data: guide })
  })

  it('explica los tres momentos sin pedir la guía hasta que la abren', () => {
    renderCard()
    expect(screen.getByText('Al conectarse.')).toBeInTheDocument()
    expect(screen.getByText('Mientras trabaja.')).toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('abre con las instrucciones del handshake y navega por las secciones', async () => {
    renderCard()
    fireEvent.click(screen.getByText('Ver la guía'))
    await screen.findByRole('dialog')
    expect(get).toHaveBeenCalledWith('/mcp-tokens/guide')
    expect(screen.getByTestId('agent-guide-content')).toHaveTextContent('Estás conectado a BlissTracker')

    fireEvent.click(screen.getByRole('button', { name: 'Tareas y jornada' }))
    expect(screen.getByRole('heading', { name: 'Tareas sin duplicados (obligatorio)' })).toBeInTheDocument()
  })

  it('si falla la carga lo dice y no abre nada', async () => {
    get.mockRejectedValue(new Error('500'))
    renderCard()
    fireEvent.click(screen.getByText('Ver la guía'))
    await screen.findByText('No se pudo cargar la guía. Probá de nuevo.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
