import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// Agentes compartidos (Fase 3 de docs/plans/agentes-carpetas-y-compartir.md): la
// insignia + "Agregar a mi cuenta", la configuración del dueño en Preferencias y la
// lista de agentes del equipo que se pueden agregar.
vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }))

import api from '../../api/client'
import AgentShareActions from '../../components/AgentShareActions'
import { AgentShareSettings } from '../../components/preferences/agentRow'
import { teamShareableAgents } from '../../lib/agentFolders'

const shared = { id: 5, label: 'SEO bot', shareable: true, shareUrl: 'https://grok.com/share/abc', isMine: false }

describe('AgentShareActions', () => {
  it('sin shareUrl no dibuja nada (apagado o sin link)', () => {
    const { container } = render(<AgentShareActions agent={{ ...shared, shareUrl: null }} />)
    expect(container).toBeEmptyDOMElement()
    const r2 = render(<AgentShareActions agent={undefined} />)
    expect(r2.container).toBeEmptyDOMElement()
  })

  it('de otra persona: insignia y link que abre en otra pestaña, sin subir el click', () => {
    const onRow = vi.fn()
    render(<div onClick={onRow}><AgentShareActions agent={shared} /></div>)
    expect(screen.getByText('Compartido')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Agregar a mi cuenta/ })
    expect(link).toHaveAttribute('href', 'https://grok.com/share/abc')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    fireEvent.click(link)
    expect(onRow).not.toHaveBeenCalled()
  })

  it('propio: solo la insignia', () => {
    render(<AgentShareActions agent={{ ...shared, isMine: true }} />)
    expect(screen.getByText('Compartido')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('AgentShareSettings (Preferencias, el dueño)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('arranca apagado y sin el campo; encenderlo guarda shareable', async () => {
    api.patch.mockResolvedValue({ data: { shareable: true, shareUrl: null } })
    const onSaved = vi.fn()
    render(<AgentShareSettings token={{ id: 5, shareable: false, shareUrl: null }} onSaved={onSaved} />)
    expect(screen.queryByLabelText(/link para compartir/)).toBeNull()
    fireEvent.click(screen.getByRole('switch'))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/agents/5', { shareable: true }))
    expect(onSaved).toHaveBeenCalledWith({ id: 5, shareable: true, shareUrl: null })
  })

  it('encendido, guarda el link; apagarlo después conserva el link guardado', async () => {
    api.patch.mockResolvedValue({ data: { shareable: true, shareUrl: 'https://grok.com/share/abc' } })
    const onSaved = vi.fn()
    const { rerender } = render(<AgentShareSettings token={{ id: 5, shareable: true, shareUrl: null }} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText(/link para compartir/), { target: { value: 'https://grok.com/share/abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/agents/5', { shareUrl: 'https://grok.com/share/abc' }))
    expect(onSaved).toHaveBeenLastCalledWith({ id: 5, shareable: true, shareUrl: 'https://grok.com/share/abc' })

    // La respuesta pública de un agente apagado no trae la URL: no hay que perderla.
    api.patch.mockResolvedValue({ data: { shareable: false, shareUrl: null } })
    rerender(<AgentShareSettings token={{ id: 5, shareable: true, shareUrl: 'https://grok.com/share/abc' }} onSaved={onSaved} />)
    fireEvent.click(screen.getByRole('switch'))
    await waitFor(() => expect(onSaved).toHaveBeenLastCalledWith({ id: 5, shareable: false, shareUrl: 'https://grok.com/share/abc' }))
  })

  it('muestra el error del backend (por ejemplo, un link que no es https)', async () => {
    api.patch.mockRejectedValue({ response: { data: { error: 'El link para compartir tiene que ser una URL https:// válida' } } })
    render(<AgentShareSettings token={{ id: 5, shareable: true, shareUrl: null }} onSaved={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/link para compartir/), { target: { value: 'http://x.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('https://')
  })
})

describe('teamShareableAgents', () => {
  const projects = [
    { id: 3, name: 'Cliente X', members: [{ user: { id: 7 } }] },
    { id: 4, name: 'Cliente Y', members: [{ user: { id: 8 } }] },
    { id: 6, name: 'Privado', locked: true, members: [] },
  ]
  const roster = [
    { id: 1, shareUrl: 'https://grok.com/a', isMine: false, projects: [{ id: 3, name: 'Cliente X' }, { id: 4, name: 'Cliente Y' }] },
    { id: 2, shareUrl: 'https://grok.com/b', isMine: false, projects: [{ id: 4, name: 'Cliente Y' }] },
    { id: 3, shareUrl: 'https://grok.com/c', isMine: true, projects: [{ id: 3, name: 'Cliente X' }] },
    { id: 4, shareUrl: null, isMine: false, projects: [{ id: 3, name: 'Cliente X' }] },
    { id: 5, shareUrl: 'https://grok.com/e', isMine: false, projects: [{ id: 6, name: 'Privado' }] },
  ]

  it('solo compartidos de otros en proyectos donde soy del equipo, con los proyectos en común', () => {
    const out = teamShareableAgents({ roster, projects, userId: 7 })
    expect(out.map(a => a.id)).toEqual([1])
    expect(out[0].commonProjects).toEqual([{ id: 3, name: 'Cliente X' }])
  })
})
