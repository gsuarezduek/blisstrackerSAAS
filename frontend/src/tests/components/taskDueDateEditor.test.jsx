// Fecha límite en el detalle de la tarea (TaskDueDateEditor): quién la puede cambiar y
// que use su endpoint propio, PATCH /tasks/:id/due-date.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const patch = vi.fn()
vi.mock('../../api/client', () => ({ default: { patch: (...a) => patch(...a) } }))
let mockUser = { id: 1, isAdmin: false }
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }))

import TaskDueDateEditor from '../../components/dashboard/TaskDueDateEditor'

const IN_10 = new Date(Date.now() + 10 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
const IN_20 = new Date(Date.now() + 20 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
const base = { id: 7, userId: 2, createdById: 1, status: 'PENDING', dueDate: null, scheduledFor: null }

describe('TaskDueDateEditor', () => {
  beforeEach(() => { patch.mockReset(); mockUser = { id: 1, isAdmin: false } })

  it('quien delegó la tarea puede ponerle fecha límite', async () => {
    patch.mockResolvedValue({ data: { ...base, dueDate: IN_10 } })
    const onSaved = vi.fn()
    render(<TaskDueDateEditor task={base} onSaved={onSaved} />)

    fireEvent.click(screen.getByRole('button', { name: 'Poner una' }))
    expect(screen.getByText(/Le avisamos del cambio/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Fecha límite'), { target: { value: IN_10 } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(patch).toHaveBeenCalledWith('/tasks/7/due-date', { dueDate: IN_10 }))
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ dueDate: IN_10 }))
  })

  it('"Quitar" manda null', async () => {
    patch.mockResolvedValue({ data: { ...base, dueDate: null } })
    render(<TaskDueDateEditor task={{ ...base, dueDate: IN_10 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/tasks/7/due-date', { dueDate: null }))
  })

  it('alguien ajeno la ve pero no la puede cambiar', () => {
    mockUser = { id: 9, isAdmin: false }
    render(<TaskDueDateEditor task={{ ...base, dueDate: IN_20 }} />)
    expect(screen.getByText(/Fecha límite:/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cambiar' })).toBeNull()
  })

  it('ajeno y sin fecha: no muestra nada', () => {
    mockUser = { id: 9, isAdmin: false }
    const { container } = render(<TaskDueDateEditor task={base} />)
    expect(container.textContent).toBe('')
  })

  it('una completada no se puede cambiar', () => {
    render(<TaskDueDateEditor task={{ ...base, status: 'COMPLETED', dueDate: IN_10 }} />)
    expect(screen.queryByRole('button', { name: 'Cambiar' })).toBeNull()
  })

  it('el error del backend se muestra', async () => {
    patch.mockRejectedValue({ response: { data: { error: 'La fecha límite no puede ser anterior a hoy.' } } })
    render(<TaskDueDateEditor task={base} />)
    fireEvent.click(screen.getByRole('button', { name: 'Poner una' }))
    fireEvent.change(screen.getByLabelText('Fecha límite'), { target: { value: IN_10 } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('La fecha límite no puede ser anterior a hoy.')).toBeTruthy()
  })
})
