// Renovación silenciosa de la sesión (auditoría 6.1): se renueva en la última
// hora antes de vencer y solo si hubo actividad en la última media hora.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a) } }))

import { decodeToken, shouldRefresh, refreshIfNeeded } from '../../lib/sessionRefresh'


// happy-dom no da un localStorage con la API completa (ver tests/lib/oauthResultBridge.test.js).
function memoryStorage() {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: k => { map.delete(k) },
    clear: () => map.clear(),
  }
}

const NOW = Date.UTC(2026, 11, 21, 15)
function token(claims) {
  const b64 = s => btoa(JSON.stringify(s)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${b64({ alg: 'HS256' })}.${b64(claims)}.firma`
}
const expIn = mins => Math.floor((NOW + mins * 60000) / 1000)

describe('decodeToken', () => {
  it('lee los claims (base64url) y tolera basura', () => {
    expect(decodeToken(token({ userId: 3 }))).toEqual({ userId: 3 })
    expect(decodeToken('no-es-un-jwt')).toBeNull()
  })
})

describe('shouldRefresh', () => {
  it('falta menos de una hora y hubo actividad reciente: sí', () => {
    expect(shouldRefresh(token({ exp: expIn(40) }), { now: NOW, lastActivity: NOW - 5 * 60000 })).toBe(true)
  })
  it('falta mucho: no', () => {
    expect(shouldRefresh(token({ exp: expIn(300) }), { now: NOW, lastActivity: NOW })).toBe(false)
  })
  it('sin actividad en la última media hora (pestaña olvidada): no', () => {
    expect(shouldRefresh(token({ exp: expIn(40) }), { now: NOW, lastActivity: NOW - 45 * 60000 })).toBe(false)
  })
  it('ya vencido o sin token: no (el backend no lo renueva)', () => {
    expect(shouldRefresh(token({ exp: expIn(-1) }), { now: NOW, lastActivity: NOW })).toBe(false)
    expect(shouldRefresh(null, { now: NOW })).toBe(false)
  })
})

describe('refreshIfNeeded', () => {
  beforeEach(() => { post.mockReset(); vi.stubGlobal('localStorage', memoryStorage()) })

  it('pide uno nuevo sin redirigir y lo guarda', async () => {
    const old = token({ exp: expIn(30) })
    localStorage.setItem('token', old)
    post.mockResolvedValue({ data: { token: 'nuevo' } })
    expect(await refreshIfNeeded({ now: NOW, lastActivity: NOW })).toBe('nuevo')
    expect(post).toHaveBeenCalledWith('/auth/refresh', null, { skipAuthRedirect: true })
    expect(localStorage.getItem('token')).toBe('nuevo')
  })

  it('no pisa si mientras tanto cambió el token (logout u otra cuenta)', async () => {
    localStorage.setItem('token', token({ exp: expIn(30) }))
    post.mockImplementation(async () => { localStorage.setItem('token', 'de-otra-pestana'); return { data: { token: 'nuevo' } } })
    await refreshIfNeeded({ now: NOW, lastActivity: NOW })
    expect(localStorage.getItem('token')).toBe('de-otra-pestana')
  })

  it('si el backend dice que pasó el tope, sigue con el token actual', async () => {
    const old = token({ exp: expIn(30) })
    localStorage.setItem('token', old)
    post.mockRejectedValue({ response: { status: 401, data: { code: 'SESSION_MAX_AGE' } } })
    expect(await refreshIfNeeded({ now: NOW, lastActivity: NOW })).toBeNull()
    expect(localStorage.getItem('token')).toBe(old)
  })

  it('dos llamadas juntas hacen un solo pedido', async () => {
    localStorage.setItem('token', token({ exp: expIn(30) }))
    post.mockResolvedValue({ data: { token: 'nuevo' } })
    await Promise.all([refreshIfNeeded({ now: NOW, lastActivity: NOW }), refreshIfNeeded({ now: NOW, lastActivity: NOW })])
    expect(post).toHaveBeenCalledTimes(1)
  })
})
