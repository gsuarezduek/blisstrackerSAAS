// Errores visibles (auditoría 6.6): los "agregar rápido" de EOS limpiaban el texto
// aunque el guardado fallara. Ahora se limpia solo si se guardó y si no, se dice.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QuickAddTodo } from '../../components/eos/TraccionMeetings'
import { QuickAddRock } from '../../components/eos/TraccionRocas'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

const cases = [
  ['QuickAddTodo', QuickAddTodo, /Nuevo to-do/],
  ['QuickAddRock', QuickAddRock, /Nueva roca/],
]

describe.each(cases)('%s', (_name, Component, placeholder) => {
  it('si falla, el texto queda y se ve el error', async () => {
    const onAdd = vi.fn().mockRejectedValue({ response: { data: { error: 'Sin permiso para editar EOS' } } })
    render(<Component onAdd={onAdd} />)
    const input = screen.getByPlaceholderText(placeholder)
    fireEvent.change(input, { target: { value: 'Cerrar 3 clientes' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Sin permiso para editar EOS')).toBeInTheDocument()
    expect(input).toHaveValue('Cerrar 3 clientes')
  })

  it('si se guarda, limpia el campo y el error', async () => {
    const onAdd = vi.fn().mockRejectedValueOnce(new Error('red')).mockResolvedValueOnce()
    render(<Component onAdd={onAdd} />)
    const input = screen.getByPlaceholderText(placeholder)
    fireEvent.change(input, { target: { value: 'Cerrar 3 clientes' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('alert')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(input).toHaveValue(''))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onAdd).toHaveBeenCalledWith('Cerrar 3 clientes')
  })
})
