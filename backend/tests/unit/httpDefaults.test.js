/**
 * Timeout global de axios (lib/httpDefaults.js): ninguna llamada saliente puede
 * quedar colgada sin límite, y un timeout explícito siempre gana.
 */
const http = require('http')
const axios = require('axios')
const { DEFAULT_TIMEOUT_MS } = require('../../src/lib/httpDefaults')

describe('lib/httpDefaults', () => {
  it('fija un timeout por defecto de 30 s en axios', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000)
    expect(axios.defaults.timeout).toBe(DEFAULT_TIMEOUT_MS)
  })

  it('las instancias de axios.create lo heredan, salvo que fijen el suyo', () => {
    expect(axios.create().defaults.timeout).toBe(DEFAULT_TIMEOUT_MS)
    expect(axios.create({ timeout: 15_000 }).defaults.timeout).toBe(15_000)
  })

  it('se carga con la app, antes que cualquier servicio', () => {
    const src = require('fs').readFileSync(require.resolve('../../src/app.js'), 'utf8')
    const lines = src.split('\n')
    const idx = lines.findIndex(l => l.includes("require('./lib/httpDefaults')"))
    expect(idx).toBeGreaterThanOrEqual(0)
    // Solo dotenv va antes: ningún require de servicios o rutas.
    expect(lines.slice(0, idx).filter(l => /require\(/.test(l))).toEqual(["require('dotenv').config()"])
  })

  it('corta una respuesta que nunca llega (no queda colgada)', async () => {
    const server = http.createServer(() => { /* acepta y nunca contesta */ })
    await new Promise(r => server.listen(0, r))
    const { port, family } = server.address()
    const host = family === 'IPv6' || family === 6 ? '[::1]' : '127.0.0.1'
    try {
      // Mismo mecanismo que el default, con un tope corto para que el test sea rápido.
      await expect(axios.get(`http://${host}:${port}/`, { timeout: 200 }))
        .rejects.toMatchObject({ code: 'ECONNABORTED' })
    } finally {
      server.closeAllConnections()
      await new Promise(r => server.close(r))
    }
  })
})
