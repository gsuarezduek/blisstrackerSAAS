/**
 * Los eventos de Contenido viajan a todo el workspace con solo ids (la pieza puede
 * ser de un proyecto privado). El hook entrega esos ids y el modal vuelve a pedir
 * el hilo por HTTP en vez de insertar un comentario que ya no viene en el evento.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const listeners = new Map()
const fakeSocket = {
  on: (ev, fn) => listeners.set(ev, fn),
  off: (ev) => listeners.delete(ev),
}
vi.mock('../../../lib/socket', () => ({ connectSocket: () => fakeSocket }))
vi.mock('../../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import api from '../../../api/client'
import useContentSocket from '../../../components/contenido/useContentSocket'
import { useContentComments } from '../../../components/contenido/useContentPieces'

beforeEach(() => { listeners.clear(); vi.clearAllMocks() })

describe('useContentSocket', () => {
  test('entrega ids y descarta otros proyectos', () => {
    const h = { onPieceUpdated: vi.fn(), onPieceCreated: vi.fn(), onCommentNew: vi.fn() }
    renderHook(() => useContentSocket(10, h))

    listeners.get('content:piece:updated')({ projectId: 10, id: 5 })
    listeners.get('content:piece:created')({ projectId: 10, id: 6 })
    listeners.get('content:comment:new')({ projectId: 10, pieceId: 5, id: 9 })
    listeners.get('content:piece:updated')({ projectId: 11, id: 7 })

    expect(h.onPieceUpdated).toHaveBeenCalledTimes(1)
    expect(h.onPieceUpdated).toHaveBeenCalledWith(5)
    expect(h.onPieceCreated).toHaveBeenCalledWith(6)
    expect(h.onCommentNew).toHaveBeenCalledWith(5, 9)
  })
})

describe('useContentComments.refreshComments', () => {
  test('vuelve a pedir el hilo y no pierde un envío propio más nuevo', async () => {
    api.get.mockResolvedValueOnce({ data: { comments: [{ id: 1, body: 'a' }] } })
    const { result } = renderHook(() => useContentComments(10, 5))
    await waitFor(() => expect(result.current.comments).toHaveLength(1))

    // El propio (id 3) ya está en pantalla, pero el GET que dispara el aviso de un
    // comentario ajeno (id 2) salió antes de que se guardara y no lo trae.
    api.post.mockResolvedValueOnce({ data: { id: 3, body: 'mío' } })
    await act(async () => { await result.current.addComment('mío') })
    api.get.mockResolvedValueOnce({ data: { comments: [{ id: 1, body: 'a' }, { id: 2, body: 'b' }] } })
    await act(async () => { result.current.refreshComments() })

    await waitFor(() => expect(result.current.comments.map(c => c.id)).toEqual([1, 2, 3]))
    expect(api.get).toHaveBeenLastCalledWith('/contenido/projects/10/pieces/5/comments')
  })
})
