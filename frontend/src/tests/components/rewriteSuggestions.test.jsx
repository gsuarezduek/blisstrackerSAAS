// Coach GTD: la sugerencia para reformular una tarea vaga vive en su tarjeta (chip
// "Reformular") y en el insight del día; "Usar este texto" renombra la tarea y
// "Está bien así" la descarta. Ver components/dashboard/RewriteSuggestions.jsx.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const get = vi.fn()
const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: (...a) => post(...a), patch: vi.fn(), delete: vi.fn() } }))
vi.mock('../../hooks/useMembers', () => ({ default: () => ({ members: [] }) }))
vi.mock('../../hooks/useMyAgents', () => ({ default: () => [], agentName: a => a?.label }))

import TaskCard from '../../components/TaskCard'
import { useRewriteSuggestions, RewriteSuggestionsProvider, RewriteInsightList } from '../../components/dashboard/RewriteSuggestions'

const project = { id: 1, name: 'Acme' }
const vague = { id: 10, description: 'Trabajar en la web', status: 'PENDING', starred: 0, project, _count: { comments: 0, files: 0 } }
const other = { id: 11, description: 'Enviar factura de diciembre', status: 'PENDING', starred: 0, project, _count: { comments: 0, files: 0 } }
const SUGGESTION = { id: 5, taskId: 10, original: 'Trabajar en la web', suggestion: 'Enviar 3 opciones de homepage para aprobación' }

function Harness({ onTaskUpdated, withInsight = false }) {
  const value = useRewriteSuggestions({ reloadKey: 'x', onTaskUpdated })
  return (
    <MemoryRouter>
      <RewriteSuggestionsProvider value={value}>
        {withInsight && <RewriteInsightList />}
        <TaskCard task={vague} onUpdate={vi.fn()} onDelete={vi.fn()} />
        <TaskCard task={other} onUpdate={vi.fn()} onDelete={vi.fn()} />
      </RewriteSuggestionsProvider>
    </MemoryRouter>
  )
}

describe('Sugerencias del coach GTD', () => {
  beforeEach(() => {
    get.mockReset(); post.mockReset()
    get.mockResolvedValue({ data: [SUGGESTION] })
  })

  it('solo la tarea vaga muestra "Reformular", y el panel se abre al tocarlo', async () => {
    render(<Harness />)
    const chips = await screen.findAllByRole('button', { name: /Reformular/ })
    expect(chips).toHaveLength(1)
    expect(screen.queryByText(/Enviar 3 opciones/)).toBeNull()
    fireEvent.click(chips[0])
    expect(screen.getByText(/Enviar 3 opciones de homepage/)).toBeTruthy()
  })

  it('"Usar este texto" renombra la tarea y el chip desaparece', async () => {
    const renamed = { ...vague, description: SUGGESTION.suggestion }
    post.mockResolvedValue({ data: { task: renamed } })
    const onTaskUpdated = vi.fn()
    render(<Harness onTaskUpdated={onTaskUpdated} />)
    fireEvent.click(await screen.findByRole('button', { name: /Reformular/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Usar este texto' }))

    await waitFor(() => expect(onTaskUpdated).toHaveBeenCalledWith(renamed))
    expect(post).toHaveBeenCalledWith('/tasks/rewrite-suggestions/5/apply')
    expect(screen.queryByRole('button', { name: /Reformular/ })).toBeNull()
  })

  it('"Está bien así" la descarta sin renombrar', async () => {
    post.mockResolvedValue({ data: { ok: true } })
    const onTaskUpdated = vi.fn()
    render(<Harness onTaskUpdated={onTaskUpdated} />)
    fireEvent.click(await screen.findByRole('button', { name: /Reformular/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Está bien así' }))

    await waitFor(() => expect(screen.queryByRole('button', { name: /Reformular/ })).toBeNull())
    expect(post).toHaveBeenCalledWith('/tasks/rewrite-suggestions/5/dismiss')
    expect(onTaskUpdated).not.toHaveBeenCalled()
  })

  it('el insight lista la misma sugerencia con la tarea original', async () => {
    render(<Harness withInsight />)
    expect(await screen.findByText('Una tarea se puede escribir más concreta')).toBeTruthy()
    expect(screen.getByText('«Trabajar en la web»')).toBeTruthy()
  })

  it('si el servidor rechaza, muestra el error y deja la sugerencia', async () => {
    post.mockRejectedValue({ response: { data: { error: 'La tarea cambió desde que se hizo la sugerencia' } } })
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: /Reformular/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Usar este texto' }))
    expect(await screen.findByText('La tarea cambió desde que se hizo la sugerencia')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reformular/ })).toBeTruthy()
  })
})
