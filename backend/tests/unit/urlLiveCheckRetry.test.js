/**
 * checkUrlsLive con `retries`: vuelve a pedir lo que falló por algo pasajero (timeout,
 * red, 5xx) y NO lo que respondió (un 301 o un 404 son respuestas). Existe porque los
 * hallazgos de hreflang salían "sin verificar" por un timeout suelto.
 */
jest.mock('axios', () => ({ get: jest.fn() }))
jest.mock('../../src/lib/safeUrl', () => ({ assertPublicUrl: jest.fn().mockResolvedValue(undefined) }))

const axios = require('axios')
const { checkUrlsLive, isTransientFailure } = require('../../src/lib/urlLiveCheck')

const BASE = 'https://mdzrentacar.com'
const ok = () => ({ status: 200, headers: { 'content-type': 'application/json' }, data: { destroy: () => {} } })

describe('checkUrlsLive — reintento ante fallas pasajeras', () => {
  beforeEach(() => jest.clearAllMocks())

  it('reintenta un timeout y se queda con la segunda respuesta', async () => {
    axios.get
      .mockRejectedValueOnce(Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }))
      .mockResolvedValueOnce(ok())
    const out = await checkUrlsLive([`${BASE}/es/`], { retries: 1 })
    expect(axios.get).toHaveBeenCalledTimes(2)
    expect(out.get(`${BASE}/es/`).status).toBe(200)
    expect(out.get(`${BASE}/es/`).error).toBeNull()
  })

  it('no reintenta un 404: es una respuesta, no una falla', async () => {
    axios.get.mockResolvedValue({ status: 404, headers: { 'content-type': 'application/json' }, data: { destroy: () => {} } })
    await checkUrlsLive([`${BASE}/vieja/`], { retries: 1 })
    expect(axios.get).toHaveBeenCalledTimes(1)
  })

  it('sin retries se comporta como siempre', async () => {
    axios.get.mockRejectedValue(new Error('socket hang up'))
    const out = await checkUrlsLive([`${BASE}/es/`])
    expect(axios.get).toHaveBeenCalledTimes(1)
    expect(out.get(`${BASE}/es/`).error).toMatch(/socket hang up/)
  })

  it('isTransientFailure distingue falla de respuesta', () => {
    expect(isTransientFailure({ error: 'timeout', status: null })).toBe(true)
    expect(isTransientFailure({ error: null, status: 503 })).toBe(true)
    expect(isTransientFailure({ error: null, status: 301 })).toBe(false)
    expect(isTransientFailure({ error: null, status: 404 })).toBe(false)
  })
})
