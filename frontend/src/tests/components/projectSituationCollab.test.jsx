/**
 * Situación de la cuenta colaborativa: la hoja actual se edita con el editor
 * colaborativo (docKey "situation:<id>"), las anteriores se ven de solo lectura, y
 * una hoja nueva se crea en el acto — si se cierra sin que nadie escriba, se borra.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
// El editor real abre un WebSocket: acá se reemplaza por uno que deja "escribir".
vi.mock('../../components/CollaborativeRichTextEditor', () => ({
  default: ({ docKey, onChange }) => (
    <div data-testid="collab-editor" data-dockey={docKey}>
      <button onClick={() => onChange?.('<p>Escrito entre varios</p>', false)}>escribir</button>
    </div>
  ),
}))
import api from '../../api/client'
import ProjectSituation from '../../components/ProjectSituation'

const AT = '2026-12-01T12:00:00Z'
const entry = (id, content, extra = {}) => ({
  id, content, createdAt: AT, updatedAt: AT, createdBy: { id: 1, name: 'Ana' }, canDelete: true, ...extra,
})

beforeEach(() => vi.resetAllMocks())

describe('ProjectSituation', () => {
  test('"Editar" abre el editor colaborativo de la hoja actual', async () => {
    api.get.mockResolvedValue({ data: { entries: [entry(3, '<p>Vigente</p>'), entry(2, '<p>Vieja</p>')] } })
    render(<ProjectSituation encodedProjectId="5" />)

    expect(await screen.findByText('Vigente')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Editar'))
    expect(screen.getByTestId('collab-editor')).toHaveAttribute('data-dockey', 'situation:3')
  })

  test('una hoja anterior se ve sin botón de editar', async () => {
    api.get.mockResolvedValue({ data: { entries: [entry(3, '<p>Vigente</p>'), entry(2, '<p>Vieja</p>')] } })
    render(<ProjectSituation encodedProjectId="5" />)

    await screen.findByText('Vigente')
    fireEvent.click(screen.getByTitle('Ver hoja anterior'))
    expect(screen.getByText('Vieja')).toBeInTheDocument()
    expect(screen.queryByText('Editar')).not.toBeInTheDocument()
  })

  test('"+ Nueva hoja" la crea en el acto; "Listo" sin escribir la borra', async () => {
    api.get
      .mockResolvedValueOnce({ data: { entries: [entry(3, '<p>Vigente</p>')] } })
      .mockResolvedValueOnce({ data: { entries: [entry(4, ''), entry(3, '<p>Vigente</p>')] } })
      .mockResolvedValueOnce({ data: { entries: [entry(3, '<p>Vigente</p>')] } })
    api.post.mockResolvedValue({ status: 201, data: entry(4, '') })
    api.delete.mockResolvedValue({ data: { ok: true } })
    render(<ProjectSituation encodedProjectId="5" />)

    await screen.findByText('Vigente')
    fireEvent.click(screen.getByText('+ Nueva hoja'))
    expect(await screen.findByTestId('collab-editor')).toHaveAttribute('data-dockey', 'situation:4')
    expect(api.post).toHaveBeenCalledWith('/projects/5/situation', { content: '' })

    fireEvent.click(screen.getByText('Listo'))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/projects/5/situation/4'))
    expect(await screen.findByText('Vigente')).toBeInTheDocument()
  })

  test('si se escribió, "Listo" la conserva y muestra lo último del editor', async () => {
    api.get
      .mockResolvedValueOnce({ data: { entries: [entry(3, '<p>Vigente</p>')] } })
      .mockResolvedValueOnce({ data: { entries: [entry(4, ''), entry(3, '<p>Vigente</p>')] } })
      // El servidor todavía no terminó de guardar: el listado trae la hoja vacía.
      .mockResolvedValueOnce({ data: { entries: [entry(4, ''), entry(3, '<p>Vigente</p>')] } })
    api.post.mockResolvedValue({ status: 201, data: entry(4, '') })
    render(<ProjectSituation encodedProjectId="5" />)

    await screen.findByText('Vigente')
    fireEvent.click(screen.getByText('+ Nueva hoja'))
    fireEvent.click(await screen.findByText('escribir'))
    fireEvent.click(screen.getByText('Listo'))

    expect(await screen.findByText('Escrito entre varios')).toBeInTheDocument()
    expect(api.delete).not.toHaveBeenCalled()
  })

  test('una vacía que devolvió el backend (la creó otro a la vez) no se borra al salir', async () => {
    api.get
      .mockResolvedValueOnce({ data: { entries: [entry(3, '<p>Vigente</p>')] } })
      .mockResolvedValue({ data: { entries: [entry(4, ''), entry(3, '<p>Vigente</p>')] } })
    api.post.mockResolvedValue({ status: 200, data: entry(4, '') })
    render(<ProjectSituation encodedProjectId="5" />)

    await screen.findByText('Vigente')
    fireEvent.click(screen.getByText('+ Nueva hoja'))
    await screen.findByTestId('collab-editor')
    fireEvent.click(screen.getByText('Listo'))
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3))
    expect(api.delete).not.toHaveBeenCalled()
  })
})
