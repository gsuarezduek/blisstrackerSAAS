/**
 * `whatsapp:message` llega a todo el workspace con solo ids; quien tiene el chat
 * abierto pide la última página y la mezcla con lo que ya muestra.
 */
import { describe, test, expect, vi } from 'vitest'

vi.mock('../../api/client', () => ({ default: { get: vi.fn() } }))
import api from '../../api/client'
import { fetchLatestMessages, mergeMessages } from '../../lib/whatsappRealtime'

describe('fetchLatestMessages', () => {
  test('pide una página corta del chat', async () => {
    api.get.mockResolvedValueOnce({ data: { messages: [{ id: 4 }] } })
    expect(await fetchLatestMessages(7)).toEqual([{ id: 4 }])
    expect(api.get).toHaveBeenCalledWith('/whatsapp/conversations/7/messages', { params: { limit: 20 } })
  })
})

describe('mergeMessages', () => {
  test('suma los nuevos en orden de id', () => {
    const prev = [{ id: 1 }, { id: 3 }]
    expect(mergeMessages(prev, [{ id: 2 }, { id: 3 }, { id: 4 }]).map(m => m.id)).toEqual([1, 2, 3, 4])
  })

  test('no pisa un mensaje que ya está (su tilde pudo cambiar después del pedido)', () => {
    const prev = [{ id: 1, status: 'read' }]
    expect(mergeMessages(prev, [{ id: 1, status: 'sent' }])).toBe(prev)
  })
})

describe('reacciones: removeMessages / applyReactionResult', () => {
  test('saca las filas que el backend borró', async () => {
    const { removeMessages } = await import('../../lib/whatsappRealtime')
    const prev = [{ id: 1 }, { id: 2 }]
    expect(removeMessages(prev, [2]).map(m => m.id)).toEqual([1])
    expect(removeMessages(prev, [9])).toBe(prev)
  })

  test('suma la reacción nueva y saca la que reemplazó', async () => {
    const { applyReactionResult } = await import('../../lib/whatsappRealtime')
    const prev = [{ id: 1 }, { id: 5, reactionEmoji: '👍' }]
    expect(applyReactionResult(prev, { reaction: { id: 7, reactionEmoji: '❤️' }, removedIds: [5] }).map(m => m.id)).toEqual([1, 7])
    expect(applyReactionResult(prev, { reaction: null, removedIds: [5] }).map(m => m.id)).toEqual([1])
  })
})
