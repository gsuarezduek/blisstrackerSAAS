// Sesión vencida sin recargar (auditoría 6.2) y "volver adonde estaba" (6.4):
// el interceptor de api/client.js deja en espera el pedido rechazado por sesión,
// lo reintenta al reingresar, y los 401 que no son de sesión no tocan nada.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AxiosError } from 'axios'

vi.mock('../../utils/domain', async orig => ({
  ...(await orig()),
  isWorkspaceSubdomain: () => true,
  workspaceSlugFromHostname: () => 'bliss',
}))

import api from '../../api/client'
import { resumeSession, abandonSession, isSessionExpired, __resetSessionExpiry } from '../../lib/sessionExpiry'

function respond(status, data, config) {
  const response = { status, data, headers: {}, config, statusText: '' }
  if (status < 400) return Promise.resolve(response)
  return Promise.reject(new AxiosError('fail', String(status), config, null, response))
}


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

let calls
let handler
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  calls = []
  __resetSessionExpiry()
  localStorage.setItem('token', 'viejo')
  api.defaults.adapter = config => {
    calls.push({ url: config.url, auth: config.headers.Authorization })
    return handler(config, calls.length)
  }
  window.history.replaceState({}, '', '/proyectos/7?tab=nube')
})
afterEach(() => { vi.unstubAllGlobals() })

describe('interceptor de sesión', () => {
  it('un 401 de sesión espera el reingreso y reintenta con el token nuevo, sin recargar', async () => {
    const onExpired = vi.fn()
    window.addEventListener('bliss:session-expired', onExpired)
    handler = (config, n) => n === 1 ? respond(401, { code: 'SESSION_INVALID' }, config) : respond(200, { ok: true }, config)

    const pending = api.patch('/content/pieces/3', { caption: 'texto a medio escribir' })
    await vi.waitFor(() => expect(onExpired).toHaveBeenCalledTimes(1))
    expect(isSessionExpired()).toBe(true)
    expect(localStorage.getItem('token')).toBe('viejo') // no se borra mientras espera

    resumeSession('nuevo')
    const res = await pending
    expect(res.data).toEqual({ ok: true })
    expect(calls.map(c => c.auth)).toEqual(['Bearer viejo', 'Bearer nuevo'])
    expect(window.location.pathname).toBe('/proyectos/7')
    window.removeEventListener('bliss:session-expired', onExpired)
  })

  it('varios pedidos vencidos avisan una sola vez y se reintentan todos', async () => {
    const onExpired = vi.fn()
    window.addEventListener('bliss:session-expired', onExpired)
    handler = config => config.headers.Authorization === 'Bearer viejo'
      ? respond(401, { code: 'SESSION_EXPIRED' }, config)
      : respond(200, { url: config.url }, config)
    const a = api.get('/a'); const b = api.get('/b')
    await vi.waitFor(() => expect(calls.length).toBe(2))
    resumeSession('nuevo')
    expect((await a).data.url).toBe('/a')
    expect((await b).data.url).toBe('/b')
    expect(onExpired).toHaveBeenCalledTimes(1)
    window.removeEventListener('bliss:session-expired', onExpired)
  })

  it('un 401 de credenciales (sin código de sesión) solo rechaza: no borra el token ni abre el reingreso', async () => {
    const onExpired = vi.fn()
    window.addEventListener('bliss:session-expired', onExpired)
    handler = config => respond(401, { error: 'Credenciales inválidas' }, config)
    await expect(api.post('/workspaces/join', {})).rejects.toBeTruthy()
    expect(onExpired).not.toHaveBeenCalled()
    expect(localStorage.getItem('token')).toBe('viejo')
    window.removeEventListener('bliss:session-expired', onExpired)
  })

  it('skipAuthRedirect: el que llama maneja el 401 (la renovación, el chequeo inicial)', async () => {
    handler = config => respond(401, { code: 'SESSION_MAX_AGE' }, config)
    await expect(api.post('/auth/refresh', null, { skipAuthRedirect: true })).rejects.toBeTruthy()
    expect(isSessionExpired()).toBe(false)
    expect(localStorage.getItem('token')).toBe('viejo')
  })

  it('"ir al login" borra el token y manda al login con la ruta para volver', async () => {
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, pathname: '/proyectos/7', search: '?tab=nube', hash: '', set href(v) { assign(v) } } })
    handler = config => respond(401, { code: 'SESSION_INVALID' }, config)
    const pending = api.get('/x').catch(e => e)
    await vi.waitFor(() => expect(isSessionExpired()).toBe(true))
    abandonSession()
    expect(await pending).toBeInstanceOf(Error)
    expect(localStorage.getItem('token')).toBeNull()
    expect(assign).toHaveBeenCalledWith(`/login?next=${encodeURIComponent('/proyectos/7?tab=nube')}`)
    Object.defineProperty(window, 'location', { configurable: true, value: original })
  })
})
