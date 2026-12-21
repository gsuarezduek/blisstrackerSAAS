// Falla de red no es logout (auditoría 6.3): si /auth/me no responde, AuthContext
// conserva el token, avisa "Reintentando conexión" y reintenta. Solo un 401 real
// cierra la sesión.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'

const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: vi.fn(() => Promise.resolve({})) } }))
vi.mock('../../lib/sessionRefresh', () => ({ startSessionRefresh: () => () => {} }))

import { AuthProvider, useAuth } from '../../context/AuthContext'

function memoryStorage() {
  const map = new Map()
  return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)) }, removeItem: k => { map.delete(k) } }
}

function Probe() {
  const { user, loading, connectionLost } = useAuth()
  return <p>{loading ? 'cargando' : 'listo'}|{connectionLost ? 'sin-conexion' : 'ok'}|{user?.name ?? 'nadie'}</p>
}

beforeEach(() => {
  vi.useFakeTimers()
  get.mockReset()
  vi.stubGlobal('localStorage', memoryStorage())
  localStorage.setItem('token', 'tok')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('AuthContext: validar la sesión al abrir', () => {
  it('red caída: conserva el token, avisa y reintenta hasta que responde', async () => {
    get.mockRejectedValueOnce(new Error('Network Error'))
       .mockRejectedValueOnce({ response: { status: 503 } })
       .mockResolvedValueOnce({ data: { id: 1, name: 'Ana' } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await flush()
    expect(screen.getByText('cargando|sin-conexion|nadie')).toBeInTheDocument()
    expect(localStorage.getItem('token')).toBe('tok')
    expect(get).toHaveBeenCalledWith('/auth/me', { skipAuthRedirect: true })

    await act(async () => { vi.advanceTimersByTime(2000) }); await flush()
    expect(get).toHaveBeenCalledTimes(2)
    await act(async () => { vi.advanceTimersByTime(4000) }); await flush()
    expect(screen.getByText('listo|ok|Ana')).toBeInTheDocument()
  })

  it('volver la red reintenta enseguida', async () => {
    get.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({ data: { id: 1, name: 'Ana' } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await flush()
    await act(async () => { window.dispatchEvent(new Event('online')) }); await flush()
    expect(screen.getByText('listo|ok|Ana')).toBeInTheDocument()
  })

  it('un 401 real sí cierra la sesión', async () => {
    get.mockRejectedValueOnce({ response: { status: 401, data: { code: 'SESSION_INVALID' } } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await flush()
    expect(screen.getByText('listo|ok|nadie')).toBeInTheDocument()
    expect(localStorage.getItem('token')).toBeNull()
  })
})
