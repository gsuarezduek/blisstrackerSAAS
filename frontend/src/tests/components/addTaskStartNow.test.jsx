// "Iniciar ahora" cuando no se puede iniciar (auditoría 6.6): la tarea se crea,
// pero en vez de cerrar como si nada el modal dice por qué no arrancó.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const get = vi.fn()
const post = vi.fn()
const patch = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: (...a) => post(...a), patch: (...a) => patch(...a) } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, name: 'Ana' } }) }))
vi.mock('../../hooks/useRoles', () => ({ default: () => ({ labelFor: r => r }) }))
vi.mock('../../hooks/useMyAgents', () => ({ default: () => [], agentName: a => a?.label }))

import AddTaskModal from '../../components/AddTaskModal'

const project = { id: 5, name: 'Acme', members: [] }

beforeEach(() => {
  get.mockReset(); post.mockReset(); patch.mockReset()
  get.mockImplementation(url => Promise.resolve({ data: url.includes('checklist-templates') ? { templates: [] } : [] }))
  post.mockResolvedValue({ data: { id: 40, description: 'Enviar la propuesta a Acme', status: 'PENDING' } })
})

function startNow() {
  fireEvent.change(screen.getByPlaceholderText(/Qué vas a hacer/), { target: { value: 'Enviar la propuesta a Acme' } })
  fireEvent.click(screen.getByText('Iniciar ahora'))
}

describe('AddTaskModal — Iniciar ahora', () => {
  it('si ya hay otra en curso, la agrega como pendiente y dice por qué no arrancó', async () => {
    patch.mockRejectedValue({ response: { status: 409, data: { error: 'Ya tenés una tarea en curso: "Armar grilla". Pausala primero.' } } })
    const onAdd = vi.fn(); const onClose = vi.fn()
    render(<AddTaskModal lockedProject={project} onAdd={onAdd} onClose={onClose} />)
    startNow()
    expect(await screen.findByText(/Ya tenés una tarea en curso/)).toBeInTheDocument()
    expect(screen.getByText(/se agregó como/)).toBeInTheDocument()
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ id: 40, status: 'PENDING' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Entendido'))
    expect(onClose).toHaveBeenCalled()
  })

  it('si arranca bien, cierra con la tarea en curso', async () => {
    patch.mockResolvedValue({ data: { id: 40, status: 'IN_PROGRESS' } })
    const onAdd = vi.fn(); const onClose = vi.fn()
    render(<AddTaskModal lockedProject={project} onAdd={onAdd} onClose={onClose} />)
    startNow()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onAdd).toHaveBeenCalledWith({ id: 40, status: 'IN_PROGRESS' })
  })
})
