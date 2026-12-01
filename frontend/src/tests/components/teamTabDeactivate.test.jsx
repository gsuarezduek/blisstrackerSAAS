// Desactivar a alguien que tiene cosas a cargo en EOS: el diálogo tiene que mostrarlas y
// pedir a quién pasárselas, aunque no tenga tareas pendientes. Antes solo miraba las
// tareas, y lo de EOS quedaba "sin responsable" sin que nadie lo decidiera.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('../../components/admin/AgentsTeamBlock', () => ({ default: () => null }))

import api from '../../api/client'
import TeamTab from '../../components/admin/TeamTab'

const users = [
  { id: 1, name: 'Ana', email: 'ana@t.com', active: true, role: 'DESIGNER', isAdmin: true },
  { id: 2, name: 'Bea', email: 'bea@t.com', active: true, role: 'DESIGNER', isAdmin: false },
  { id: 3, name: 'Caro', email: 'caro@t.com', active: true, role: 'DESIGNER', isAdmin: false },
]
const noEos = { rocks: [], issues: [], todos: [], metrics: [], seats: [] }

function mockGets({ tasks = [], eos = noEos } = {}) {
  api.get.mockImplementation(async (url) => {
    if (url === '/workspaces/current/members') return { data: users }
    if (url.endsWith('/pending-tasks')) return { data: tasks }
    if (url.endsWith('/eos-ownership')) return { data: eos }
    return { data: [] }
  })
}

async function clickDeactivate(name) {
  render(<MemoryRouter><TeamTab /></MemoryRouter>)
  await screen.findAllByText(name)
  // El orden de los botones sigue el de la lista: Ana, Bea, Caro.
  const buttons = screen.getAllByRole('button', { name: 'Desactivar' })
  fireEvent.click(buttons[users.findIndex(u => u.name === name)])
}

beforeEach(() => {
  vi.clearAllMocks()
  api.patch.mockResolvedValue({ data: { ...users[1], active: false } })
})

describe('TeamTab — desactivar', () => {
  it('sin tareas ni nada en EOS desactiva directo', async () => {
    mockGets()
    await clickDeactivate('Bea')
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/workspaces/current/members/2/toggle-active', {}))
  })

  it('con cosas en EOS (sin tareas) abre el diálogo y exige elegir a quién pasárselas', async () => {
    mockGets({ eos: { ...noEos, rocks: [{ id: 1, title: 'Lanzar web' }], seats: [{ id: 9, title: 'Operaciones' }] } })
    await clickDeactivate('Bea')

    const dialog = (await screen.findByText(/Desactivar a Bea/)).closest('div.bg-white')
    expect(within(dialog).getByText(/2 cosas a cargo en EOS/)).toBeInTheDocument()
    expect(within(dialog).getByText('Lanzar web')).toBeInTheDocument()
    expect(within(dialog).queryByText('Pasar a completadas')).not.toBeInTheDocument()

    const confirm = within(dialog).getByRole('button', { name: 'Desactivar' })
    fireEvent.click(confirm)
    expect(await within(dialog).findByText(/Elegí a quién pasarle/)).toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'none' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/workspaces/current/members/2/toggle-active', { eosReassignToUserId: null }))
  })

  it('al elegir a quién reasignar las tareas, precarga a la misma persona para EOS', async () => {
    mockGets({
      tasks: [{ id: 5, description: 'Diseñar banner', status: 'PENDING', project: { name: 'Web' } }],
      eos: { ...noEos, issues: [{ id: 3, title: 'Proveedor lento' }] },
    })
    await clickDeactivate('Bea')
    const dialog = (await screen.findByText(/Desactivar a Bea/)).closest('div.bg-white')

    const [tasksSelect, eosSelect] = within(dialog).getAllByRole('combobox')
    fireEvent.change(tasksSelect, { target: { value: '3' } })
    expect(eosSelect.value).toBe('3')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Desactivar' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/workspaces/current/members/2/toggle-active',
      { taskAction: 'reassign', reassignToUserId: 3, eosReassignToUserId: 3 }))
  })
})
