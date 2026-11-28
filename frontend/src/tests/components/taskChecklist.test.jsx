import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// Subtareas (checklist) de una tarea: el componente compartido y el badge "2/4" de la
// fila del Dashboard. Ver components/dashboard/TaskChecklist.jsx.

const patch = vi.fn()
const post = vi.fn()
const del = vi.fn()
const get = vi.fn()
vi.mock('../../api/client', () => ({
  default: {
    get: (...a) => get(...a),
    patch: (...a) => patch(...a),
    post: (...a) => post(...a),
    delete: (...a) => del(...a),
  },
}))
vi.mock('../../hooks/useMembers', () => ({ default: () => ({ members: [] }) }))
vi.mock('../../hooks/useMyAgents', () => ({ default: () => [], agentName: a => a?.label || '' }))

import TaskChecklist, { moveItem } from '../../components/dashboard/TaskChecklist'
import TaskCard from '../../components/TaskCard'
import { checklistProgress, checklistToneClass } from '../../utils/format'

const project = { id: 1, name: 'Pastiza' }
const items = [
  { id: 10, text: 'Escribir el borrador', done: true, order: 0 },
  { id: 11, text: 'Revisar con el cliente', done: false, order: 1 },
]
const task = {
  id: 2, description: 'Newsletter de noviembre', status: 'PENDING', starred: 0, project,
  _count: { comments: 0, files: 0 }, checklist: items,
}

beforeEach(() => { patch.mockReset(); post.mockReset(); del.mockReset(); get.mockReset() })

describe('checklistProgress', () => {
  it('cuenta tildadas sobre el total', () => {
    expect(checklistProgress(task)).toMatchObject({ done: 1, total: 2, complete: false, label: '1/2' })
  })

  it('marca complete cuando están todas', () => {
    const p = checklistProgress({ checklist: [{ id: 1, done: true }, { id: 2, done: true }] })
    expect(p).toMatchObject({ done: 2, total: 2, complete: true })
  })

  // Sin subtareas no hay badge: también cubre las vistas cuyo include no trae `checklist`.
  it('devuelve null sin subtareas o sin el campo', () => {
    expect(checklistProgress({ checklist: [] })).toBeNull()
    expect(checklistProgress({})).toBeNull()
    expect(checklistProgress(null)).toBeNull()
  })

  it('el color va de gris a ámbar a verde', () => {
    expect(checklistToneClass(checklistProgress({ checklist: [{ done: false }] }))).toMatch(/gray/)
    expect(checklistToneClass(checklistProgress(task))).toMatch(/amber/)
    expect(checklistToneClass(checklistProgress({ checklist: [{ done: true }] }))).toMatch(/green/)
  })
})

describe('TaskChecklist', () => {
  it('tilda de forma optimista y después confirma con lo que devuelve el servidor', async () => {
    const serverItems = [{ ...items[0] }, { ...items[1], done: true }]
    patch.mockResolvedValue({ data: serverItems })
    const onUpdate = vi.fn()
    render(<TaskChecklist task={task} onUpdate={onUpdate} />)

    fireEvent.click(screen.getByText('Revisar con el cliente'))

    // Primer aviso al padre: optimista, antes de que responda el servidor.
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate.mock.calls[0][0].checklist[1].done).toBe(true)
    expect(patch).toHaveBeenCalledWith('/tasks/2/checklist/11', { done: true })

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2))
    expect(onUpdate.mock.calls[1][0].checklist).toEqual(serverItems)
  })

  it('si el servidor falla, vuelve al estado anterior', async () => {
    patch.mockRejectedValue({ response: { data: {} } })
    const onUpdate = vi.fn()
    render(<TaskChecklist task={task} onUpdate={onUpdate} />)

    fireEvent.click(screen.getByText('Revisar con el cliente'))

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2))
    expect(onUpdate.mock.calls[1][0].checklist).toEqual(items) // rollback
  })

  it('agrega una subtarea y deja el campo listo para la siguiente', async () => {
    const serverItems = [...items, { id: 12, text: 'Publicar', done: false, order: 2 }]
    post.mockResolvedValue({ data: serverItems })
    const onUpdate = vi.fn()
    render(<TaskChecklist task={task} onUpdate={onUpdate} />)

    fireEvent.click(screen.getByRole('button', { name: /Agregar otra/ }))
    const input = screen.getByPlaceholderText(/Agregar subtarea/)
    fireEvent.change(input, { target: { value: 'Publicar' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(post).toHaveBeenCalledWith('/tasks/2/checklist', { text: 'Publicar' }))
    expect(onUpdate.mock.calls[0][0].checklist).toEqual(serverItems)
    expect(screen.getByPlaceholderText(/Agregar subtarea/)).toHaveValue('')
  })

  it('en variant compact no ofrece agregar ni convertir en tarea', () => {
    render(<TaskChecklist task={task} onUpdate={vi.fn()} variant="compact" />)

    expect(screen.queryByRole('button', { name: /Agregar/ })).toBeNull()
    expect(screen.queryByTitle('Convertir en tarea propia')).toBeNull()
    expect(screen.getByText('Revisar con el cliente')).toBeInTheDocument()
  })
})

describe('TaskChecklist — reordenar arrastrando', () => {
  const three = [...items, { id: 12, text: 'Programar el envío', done: false, order: 2 }]

  it('moveItem: hacia abajo queda debajo del destino, hacia arriba encima', () => {
    expect(moveItem(three, 10, 12).map(i => i.id)).toEqual([11, 12, 10])
    expect(moveItem(three, 12, 10).map(i => i.id)).toEqual([12, 10, 11])
    expect(moveItem(three, 10, 10)).toBe(three)
  })

  it('soltar manda el orden nuevo y aplica lo que devuelve el servidor', async () => {
    const reordered = [three[2], three[0], three[1]]
    patch.mockResolvedValue({ data: reordered })
    const onUpdate = vi.fn()
    render(<TaskChecklist task={{ ...task, checklist: three }} onUpdate={onUpdate} />)

    const dataTransfer = { effectAllowed: '' }
    fireEvent.dragStart(screen.getByTestId('checklist-item-12'), { dataTransfer })
    fireEvent.dragOver(screen.getByTestId('checklist-item-10'), { dataTransfer })
    fireEvent.drop(screen.getByTestId('checklist-item-10'), { dataTransfer })

    // Optimista primero, con el orden nuevo.
    expect(onUpdate.mock.calls[0][0].checklist.map(i => i.id)).toEqual([12, 10, 11])
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/tasks/2/checklist/reorder', { ids: [12, 10, 11] }))
  })

  it('en compact las filas no son arrastrables', () => {
    render(<TaskChecklist task={{ ...task, checklist: three }} onUpdate={() => {}} variant="compact" />)
    expect(screen.getByTestId('checklist-item-10').getAttribute('draggable')).toBe('false')
  })
})

describe('TaskChecklist — plantillas del proyecto', () => {
  const templates = [{ id: 3, name: 'Nota de blog', items: ['Redactar', 'Publicar'], canDelete: true }]

  it('sin withTemplates no ofrece plantillas', () => {
    render(<TaskChecklist task={task} onUpdate={() => {}} />)
    expect(screen.queryByText('Plantillas')).toBeNull()
  })

  it('usar una plantilla agrega sus pasos a la tarea', async () => {
    get.mockResolvedValue({ data: { templates } })
    const after = [...items, { id: 20, text: 'Redactar', done: false }, { id: 21, text: 'Publicar', done: false }]
    post.mockResolvedValue({ data: after })
    const onUpdate = vi.fn()
    render(<TaskChecklist task={task} onUpdate={onUpdate} withTemplates />)

    fireEvent.click(screen.getByText('Plantillas'))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/projects/1/checklist-templates'))
    fireEvent.click(await screen.findByText('Usar'))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/tasks/2/checklist/from-template', { templateId: 3 }))
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ checklist: after })))
  })

  it('guarda el checklist actual como plantilla nueva', async () => {
    get.mockResolvedValue({ data: { templates: [] } })
    post.mockResolvedValue({ data: { id: 9, name: 'Newsletter', items: ['Escribir el borrador', 'Revisar con el cliente'], canDelete: true } })
    render(<TaskChecklist task={task} onUpdate={() => {}} withTemplates />)

    fireEvent.click(screen.getByText('Plantillas'))
    const input = await screen.findByPlaceholderText(/Guardar estas 2 subtareas/)
    fireEvent.change(input, { target: { value: 'Newsletter' } })
    fireEvent.click(screen.getByText('Guardar'))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/projects/1/checklist-templates', {
      name: 'Newsletter', items: ['Escribir el borrador', 'Revisar con el cliente'],
    }))
    expect(await screen.findByText('Newsletter')).toBeTruthy()
  })
})

describe('TaskCard — badge de progreso', () => {
  function renderCard(props) {
    return render(
      <MemoryRouter>
        <TaskCard task={task} onUpdate={vi.fn()} onDelete={vi.fn()} onOpenComments={vi.fn()} {...props} />
      </MemoryRouter>
    )
  }

  it('muestra "1/2" y despliega el checklist al tocarlo', () => {
    renderCard()

    const badge = screen.getByTitle('Ver subtareas')
    expect(badge).toHaveTextContent('1/2')
    // Plegado: el texto de las subtareas todavía no está en la fila.
    expect(screen.queryByText('Revisar con el cliente')).toBeNull()

    fireEvent.click(badge)
    expect(screen.getByText('Revisar con el cliente')).toBeInTheDocument()
  })

  it('sin subtareas no muestra el badge', () => {
    renderCard({ task: { ...task, checklist: [] } })
    expect(screen.queryByTitle('Ver subtareas')).toBeNull()
  })
})
