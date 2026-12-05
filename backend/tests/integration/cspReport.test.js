/**
 * POST /api/csp-report — violaciones de la CSP Report-Only de la app. Acepta los dos
 * formatos (report-uri y Reporting API), registra una línea sin query string (puede
 * llevar tokens) y responde 204 sin auth.
 */
const request = require('supertest')
const app = require('../../src/app')
const { extractReports } = require('../../src/lib/cspReport')

let warn
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => warn.mockRestore())

describe('POST /api/csp-report', () => {
  test('formato report-uri: 204 y una línea de log sin query string', async () => {
    const res = await request(app)
      .post('/api/csp-report')
      .set('Content-Type', 'application/csp-report')
      .send(JSON.stringify({ 'csp-report': {
        'document-uri': 'https://bliss.blisstracker.app/join?token=SECRETO',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://evil.example/x.js?k=1',
        disposition: 'report',
      } }))
    expect(res.status).toBe(204)
    const line = warn.mock.calls.map(c => c[0]).find(l => l.startsWith('[CSP]'))
    expect(line).toContain('script-src-elem')
    expect(line).toContain('https://evil.example/x.js')
    expect(line).not.toContain('SECRETO')
    expect(line).not.toContain('k=1')
  })

  test('formato Reporting API (array)', () => {
    const out = extractReports([
      { type: 'csp-violation', body: { effectiveDirective: 'img-src', blockedURL: 'https://x.test/a.png', documentURL: 'https://app/x' } },
      { type: 'deprecation', body: {} },
    ])
    expect(out.filter(Boolean)).toEqual([expect.objectContaining({ directive: 'img-src', blocked: 'https://x.test/a.png' })])
  })

  test('un cuerpo cualquiera no rompe y no registra nada', async () => {
    const res = await request(app).post('/api/csp-report').set('Content-Type', 'application/csp-report').send('{"hola":1}')
    expect(res.status).toBe(204)
    expect(warn.mock.calls.some(c => String(c[0]).startsWith('[CSP]'))).toBe(false)
  })
})
