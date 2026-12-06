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
