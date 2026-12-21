// "Programar para otro día" — ScheduleTaskModal + la opción del menú "⋯" de TaskCard.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const patch = vi.fn()
vi.mock('../../api/client', () => ({ default: { patch: (...a) => patch(...a), delete: vi.fn() } }))
vi.mock('../../hooks/useMembers', () => ({ default: () => ({ members: [] }) }))
vi.mock('../../hooks/useMyAgents', () => ({ default: () => [], agentName: () => '' }))
vi.mock('../../hooks/useWorkspaceToday', () => ({ default: () => '2026-12-21' })) // lunes
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

import TaskCard from '../../components/TaskCard'
import ScheduleTaskModal, { canScheduleTask } from '../../components/dashboard/ScheduleTaskModal'

const project = { id: 1, name: 'Pastiza' }
const task = { id: 2, userId: 1, description: 'Responder mails', status: 'PENDING', starred: 0, project, _count: { comments: 0, files: 0 } }

describe('canScheduleTask', () => {
  it('pendiente o pausada, propia, no recurrente ni de agente', () => {
    expect(canScheduleTask(task, 1)).toBe(true)
    expect(canScheduleTask({ ...task, status: 'PAUSED' }, 1)).toBe(true)
  })
  it.each([
    ['en curso', { status: 'IN_PROGRESS' }],
    ['bloqueada', { status: 'BLOCKED' }],
    ['completada', { status: 'COMPLETED' }],
    ['recurrente', { recurrenceId: 4 }],
    ['de agente', { isAgentTask: true }],
    ['de otra persona', { userId: 9 }],
  ])('no se ofrece si está %s', (_l, over) => {
    expect(canScheduleTask({ ...task, ...over }, 1)).toBe(false)
  })
  it('sin usuario no se ofrece', () => {
    expect(canScheduleTask(task, undefined)).toBe(false)
  })
})

describe('TaskCard: menú "Programar para otro día"', () => {
  beforeEach(() => patch.mockClear())

  function openMenu(props = {}) {
    render(<MemoryRouter><TaskCard task={task} onUpdate={vi.fn()} onDelete={vi.fn()} onScheduled={vi.fn()} {...props} /></MemoryRouter>)
    fireEvent.click(screen.getAllByRole('button', { name: 'Más acciones' })[0])
  }

  it('aparece en una tarea pendiente de hoy', () => {
    openMenu()
    expect(screen.getByRole('menuitem', { name: 'Programar para otro día' })).toBeTruthy()
  })

  it('en Programadas se llama "Cambiar fecha"', () => {
    openMenu({ task: { ...task, scheduledFor: '2026-12-30' }, future: true })
    expect(screen.getByRole('menuitem', { name: 'Cambiar fecha' })).toBeTruthy()
  })

  it('no aparece en una bloqueada', () => {
    openMenu({ task: { ...task, status: 'BLOCKED', blockedReason: 'x' }, onOpenComments: vi.fn() })
    expect(screen.queryByRole('menuitem', { name: 'Programar para otro día' })).toBeNull()
  })
})

describe('ScheduleTaskModal', () => {

  it('no ofrece "Hoy" y manda el día elegido', async () => {
    const onScheduled = vi.fn()
    const onClose = vi.fn()
    patch.mockResolvedValue({ data: { ...task, scheduledFor: '2026-12-22' } })
    render(<ScheduleTaskModal task={task} onClose={onClose} onScheduled={onScheduled} />)

    expect(screen.queryByRole('button', { name: 'Hoy' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mañana' }))
    fireEvent.click(screen.getByRole('button', { name: 'Programar para el mañana' }))

    await waitFor(() => expect(onScheduled).toHaveBeenCalled())
    expect(patch).toHaveBeenCalledWith('/tasks/2/schedule', { date: '2026-12-22' })
    expect(onClose).toHaveBeenCalled()
  })

  it('muestra el error del backend y no cierra', async () => {
    const onClose = vi.fn()
    patch.mockImplementation(() => Promise.reject({ response: { data: { error: 'La fecha límite es anterior a ese día.' } } }))
    render(<ScheduleTaskModal task={task} onClose={onClose} onScheduled={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mañana' }))
    fireEvent.click(screen.getByRole('button', { name: 'Programar para el mañana' }))
    expect(await screen.findByText('La fecha límite es anterior a ese día.')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

})
