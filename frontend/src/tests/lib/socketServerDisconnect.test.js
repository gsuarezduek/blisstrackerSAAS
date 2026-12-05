/**
 * El backend corta los sockets de una persona al cambiarle el rol, desactivarla o
 * cambiar su contraseña. socket.io-client no reconecta solo ante ese corte: el
 * singleton reintenta una vez, con el token que esté guardado en ese momento.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

const sockets = []
vi.mock('socket.io-client', () => ({
  io: vi.fn((url, opts) => {
    const handlers = {}
    const s = {
      opts,
      connected: true,
      on: vi.fn((e, fn) => { handlers[e] = fn }),
      connect: vi.fn(),
      disconnect: vi.fn(),
      fire: (e, ...args) => handlers[e]?.(...args),
    }
    sockets.push(s)
    return s
  }),
}))

import { connectSocket, disconnectSocket, SERVER_DISCONNECT_RETRY_MS } from '../../lib/socket'

// happy-dom no trae un localStorage con la API completa: uno en memoria.
function memoryStorage() {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() }
}

beforeEach(() => {
  vi.useFakeTimers()
  sockets.length = 0
  vi.stubGlobal('localStorage', memoryStorage())
  localStorage.setItem('token', 'viejo')
})
afterEach(() => {
  disconnectSocket()
  vi.useRealTimers()
})

describe('socket — corte del servidor', () => {
  test('reconecta después de "io server disconnect"', () => {
    const s = connectSocket()
    s.connected = false
    s.fire('disconnect', 'io server disconnect')
    expect(s.connect).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SERVER_DISCONNECT_RETRY_MS)
    expect(s.connect).toHaveBeenCalledTimes(1)
  })

  test('otros cortes los maneja socket.io-client solo', () => {
    const s = connectSocket()
    s.connected = false
    s.fire('disconnect', 'transport close')
    vi.advanceTimersByTime(SERVER_DISCONNECT_RETRY_MS * 2)
    expect(s.connect).not.toHaveBeenCalled()
  })

  test('la reconexión usa el token guardado en ese momento', () => {
    const s = connectSocket()
    localStorage.setItem('token', 'nuevo')
    const cb = vi.fn()
    s.opts.auth(cb)
    expect(cb).toHaveBeenCalledWith({ token: 'nuevo' })
  })

  test('después de un logout no reconecta el socket viejo', () => {
    const s = connectSocket()
    s.connected = false
    s.fire('disconnect', 'io server disconnect')
    disconnectSocket()
    vi.advanceTimersByTime(SERVER_DISCONNECT_RETRY_MS)
    expect(s.connect).not.toHaveBeenCalled()
  })
})
