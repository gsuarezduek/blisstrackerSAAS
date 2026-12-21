// Crear varias tareas desde Marketing (auditoría 6.6): las que fallaban se
// contaban como nada y el modal se cerraba igual. Ahora se dice cuántas fallaron.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'

const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: (...a) => post(...a) } }))
// Objeto estable: el modal recarga miembros cada vez que cambia `user`.
const auth = { user: { id: 1 } }
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }))

import BulkCreateTaskModal from '../../components/marketing/BulkCreateTaskModal'

const items = [{ key: 'a', description: 'A' }, { key: 'b', description: 'B' }, { key: 'c', description: 'C' }]

beforeEach(() => { vi.useFakeTimers(); post.mockReset() })
afterEach(() => vi.useRealTimers())

async function create(onClose) {
  render(<BulkCreateTaskModal items={items} projectId={5} projectName="Acme" onClose={onClose} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear 3 tareas' })) })
  for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve() })
}

describe('BulkCreateTaskModal', () => {
  it('si alguna falla, lo dice y no se cierra solo', async () => {
    post.mockResolvedValueOnce({}).mockRejectedValueOnce({ response: { data: { error: 'Proyecto archivado' } } }).mockResolvedValueOnce({})
    const onClose = vi.fn()
    await create(onClose)
    expect(screen.getByText('2 tarea(s) creada(s)')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Una no se pudo crear: Proyecto archivado')
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('si salen todas, se cierra solo como antes', async () => {
    post.mockResolvedValue({})
    const onClose = vi.fn()
    await create(onClose)
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1300) })
    expect(onClose).toHaveBeenCalled()
  })
})
