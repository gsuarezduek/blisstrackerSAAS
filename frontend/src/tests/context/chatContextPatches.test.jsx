/**
 * Auditoría 7.3 — un mensaje del chat no hace recargar la lista de canales en
 * cada pestaña: los eventos del socket traen lo necesario y se aplican en memoria.
 * Solo se recarga (una vez, juntando los eventos de 400 ms) cuando el evento no
 * alcanza: un canal que esta pestaña no conoce, o una reconexión.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { applyUnread, applyRead, applyMention } from '../../lib/chatChannelPatches'

const handlers = {}
const fakeSocket = {
  connected: false,
  emit: vi.fn(),
  on: vi.fn((event, fn) => { handlers[event] = fn }),
  off: vi.fn(),
}
vi.mock('../../lib/socket', () => ({ connectSocket: () => fakeSocket, disconnectSocket: vi.fn() }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: AUTH_USER }) }))
vi.mock('../../lib/chatSound', () => ({
  getChatSoundPref: () => 'all', setChatSoundPref: vi.fn(), playChatNotificationSound: vi.fn(),
}))
const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a) } }))

const AUTH_USER = { id: 1 }

import { ChatProvider, useChat, RELOAD_DEBOUNCE_MS } from '../../context/ChatContext'

const GENERAL = { id: 5, name: 'general', unreadCount: 0, mentionCount: 0, lastReadAt: null, lastMessage: { id: 100, createdAt: '2026-12-21T10:00:00Z' } }
const OTHER = { id: 6, name: 'proyecto', unreadCount: 2, mentionCount: 1, lastReadAt: null, lastMessage: { id: 90, createdAt: '2026-12-20T10:00:00Z' } }

let chat
function Grab() { chat = useChat(); return null }

async function mount() {
  render(<ChatProvider><Grab /></ChatProvider>)
  await act(async () => {}) // la carga inicial
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  for (const k of Object.keys(handlers)) delete handlers[k]
  fakeSocket.connected = false
  get.mockReset()
  get.mockResolvedValue({ data: [GENERAL, OTHER] })
})
afterEach(() => { vi.useRealTimers() })

describe('lib/chatChannelPatches', () => {
  test('un mensaje de otra persona suma un no-leído y mueve la actividad', () => {
    const next = applyUnread([GENERAL], { channelId: 5, authorId: 2, messageId: 101, createdAt: 'T' }, 1)
    expect(next[0]).toMatchObject({ unreadCount: 1, lastMessage: { id: 101, createdAt: 'T' } })
  })

  test('el propio mensaje no suma: cuenta como leído', () => {
    const next = applyUnread([GENERAL], { channelId: 5, authorId: 1, messageId: 101, createdAt: 'T' }, 1)
    expect(next[0]).toMatchObject({ unreadCount: 0, lastReadAt: 'T', lastMessage: { id: 101 } })
  })

  test('un mensaje que la lista ya incluye no se cuenta dos veces', () => {
    const next = applyUnread([GENERAL], { channelId: 5, authorId: 2, messageId: 100, createdAt: 'T' }, 1)
    expect(next[0]).toBe(GENERAL)
  })

  test('sin canal conocido o sin messageId devuelve null (hay que recargar)', () => {
    expect(applyUnread([GENERAL], { channelId: 9, authorId: 2, messageId: 101 }, 1)).toBeNull()
    expect(applyUnread([GENERAL], { channelId: 5, authorId: 2 }, 1)).toBeNull()
  })

  test('leer limpia no-leídos y menciones; una mención suma una', () => {
    expect(applyRead([OTHER], { channelId: 6, lastReadAt: 'R' })[0]).toMatchObject({ unreadCount: 0, mentionCount: 0, lastReadAt: 'R' })
    expect(applyMention([OTHER], { channelId: 6 })[0].mentionCount).toBe(2)
  })
})

describe('ChatContext', () => {
  test('un mensaje nuevo no vuelve a pedir la lista de canales', async () => {
    await mount()
    expect(get).toHaveBeenCalledTimes(1)

    act(() => handlers['chat:unread']({ channelId: 5, authorId: 2, messageId: 101, createdAt: 'T' }))
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 2) })

    expect(get).toHaveBeenCalledTimes(1)
    expect(chat.channels.find(c => c.id === 5).unreadCount).toBe(1)
    expect(chat.unreadChannelsCount).toBe(2)
  })

  test('chat:read limpia el canal sin recargar', async () => {
    await mount()
    act(() => handlers['chat:read']({ channelId: 6, lastReadAt: 'R' }))
    expect(chat.channels.find(c => c.id === 6)).toMatchObject({ unreadCount: 0, mentionCount: 0, lastReadAt: 'R' })
    expect(chat.mentionChannelsCount).toBe(0)
    expect(get).toHaveBeenCalledTimes(1)
  })

  test('la lectura de otra persona (backend anterior, a todo el workspace) no limpia mis no leídos', async () => {
    await mount()
    act(() => handlers['chat:read']({ channelId: 6, userId: 2 }))
    expect(chat.channels.find(c => c.id === 6).unreadCount).toBe(2)
  })

  test('una mención suma en su canal; otras notificaciones no tocan el chat', async () => {
    await mount()
    act(() => handlers['notification:new']({ type: 'CHAT_MENTION', channelId: 5 }))
    act(() => handlers['notification:new']({ type: 'TASK_ASSIGNED' }))
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 2) })
    expect(chat.channels.find(c => c.id === 5).mentionCount).toBe(1)
    expect(get).toHaveBeenCalledTimes(1)
  })

  test('varios eventos de un canal desconocido recargan una sola vez', async () => {
    await mount()
    act(() => {
      handlers['chat:unread']({ channelId: 9, authorId: 2, messageId: 200, createdAt: 'T' })
      handlers['chat:unread']({ channelId: 9, authorId: 2, messageId: 201, createdAt: 'T' })
      handlers['chat:unread']({ channelId: 9, authorId: 3, messageId: 202, createdAt: 'T' })
    })
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS + 10) })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('un canal que sigue sin aparecer tras recargar (privado) no vuelve a disparar recargas', async () => {
    await mount()
    act(() => handlers['chat:unread']({ channelId: 9, authorId: 2, messageId: 200, createdAt: 'T' }))
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS + 10) })
    expect(get).toHaveBeenCalledTimes(2)

    act(() => handlers['chat:unread']({ channelId: 9, authorId: 2, messageId: 201, createdAt: 'T' }))
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS + 10) })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('la primera conexión no recarga; una reconexión sí', async () => {
    await mount()
    act(() => handlers.connect())
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS + 10) })
    expect(get).toHaveBeenCalledTimes(1)

    act(() => handlers.connect())
    await act(async () => { vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS + 10) })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('markChannelRead limpia el badge localmente', async () => {
    await mount()
    act(() => chat.markChannelRead(6))
    expect(chat.channels.find(c => c.id === 6).unreadCount).toBe(0)
    expect(get).toHaveBeenCalledTimes(1)
  })
})
