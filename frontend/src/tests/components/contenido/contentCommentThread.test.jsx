/**
 * Hilo de comentarios de una pieza: el equipo escribe una nota interna por
 * default y, si el proyecto tiene a quién responderle, puede elegir "Responder
 * al cliente" — ese mensaje lo ve el cliente en el portal y le llega por email.
 */
import { describe, test, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ContentCommentThread, { joinNames } from '../../../components/contenido/ContentCommentThread'

const base = {
  comments: [],
  visibility: 'all',
  postVisibility: 'internal',
  currentUserId: 1,
  isAdmin: false,
  members: [],
  canPost: true,
  onDelete: vi.fn(),
}

function send(text) {
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('joinNames', () => {
  test('arma la lista en castellano', () => {
    expect(joinNames(['María'])).toBe('María')
    expect(joinNames(['María', 'Juan'])).toBe('María y Juan')
    expect(joinNames(['María', 'Juan', 'Pedro'])).toBe('María, Juan y Pedro')
  })
})

describe('ContentCommentThread — responder al cliente', () => {
  test('sin destinatarios no ofrece responderle al cliente', () => {
    render(<ContentCommentThread {...base} onSubmit={vi.fn()} clientRecipients={[]} />)
    expect(screen.queryByRole('radio', { name: /Responder al cliente/ })).toBeNull()
  })

  test('arranca en nota interna y postea como internal', async () => {
    const onSubmit = vi.fn().mockResolvedValue({})
    render(<ContentCommentThread {...base} onSubmit={onSubmit} clientRecipients={[{ id: 5, name: 'María' }]} />)

    expect(screen.getByRole('radio', { name: /Nota interna/ })).toHaveAttribute('aria-checked', 'true')
    send('nota para el equipo')
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('nota para el equipo', 'internal'))
  })

  test('en modo cliente dice quién lo va a ver y postea como client', async () => {
    const onSubmit = vi.fn().mockResolvedValue({})
    render(<ContentCommentThread {...base} onSubmit={onSubmit} clientRecipients={[{ id: 5, name: 'María' }, { id: 6, name: 'Juan' }]} />)

    fireEvent.click(screen.getByRole('radio', { name: /Responder al cliente/ }))
    expect(screen.getByText(/Lo ven María y Juan en el portal y les llega por email/)).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Escribile a María y Juan…')).toBeInTheDocument()

    send('Ya lo corregimos')
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Ya lo corregimos', 'client'))
  })

  test('marca los mensajes del equipo que vio el cliente', () => {
    const comments = [
      { id: 1, visibility: 'client',   body: 'respuesta', author: { id: 2, name: 'Ana', isTeam: true }, createdAt: new Date().toISOString() },
      { id: 2, visibility: 'internal', body: 'nota',      author: { id: 2, name: 'Ana', isTeam: true }, createdAt: new Date().toISOString() },
    ]
    render(<ContentCommentThread {...base} comments={comments} onSubmit={vi.fn()} clientRecipients={[]} />)
    expect(screen.getAllByText('al cliente')).toHaveLength(1)
  })
})
