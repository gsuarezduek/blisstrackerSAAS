import { describe, it, expect, vi, afterEach } from 'vitest'
import { scrubEvent, scrubBreadcrumb, scrubString } from '../../lib/monitoringScrub'
import { initMonitoring, captureError, _reset } from '../../lib/monitoring'

// Monitoreo (auditoría 9.1): espejo de backend/tests/unit/monitoring.test.js.
// A Sentry no le llegan datos personales ni secretos.
describe('monitoringScrub (front)', () => {
  it('request sin query, cuerpo, headers ni cookies', () => {
    const out = scrubEvent({ request: { url: 'https://bliss.blisstracker.app/report/x?token=abc', headers: { Referer: 'r' }, cookies: 'c' } })
    expect(out.request).toEqual({ method: undefined, url: 'https://bliss.blisstracker.app/report/x' })
  })

  it('del usuario solo el id, y tacha emails y tokens', () => {
    expect(scrubEvent({ user: { id: 3, email: 'a@b.com' } }).user).toEqual({ id: '3' })
    expect(scrubString('Bearer abc.def para pepe@mail.com')).toBe('Bearer [token] para [email]')
  })

  it('breadcrumbs de fetch sin query', () => {
    const c = scrubBreadcrumb({ category: 'fetch', data: { url: '/api/public/content-retention/zip?token=t', status_code: 500 } })
    expect(c.data).toEqual({ url: '/api/public/content-retention/zip', status_code: 500 })
  })
})

describe('monitoring (front)', () => {
  afterEach(() => _reset())

  it('sin DSN no descarga el SDK', async () => {
    const load = vi.fn()
    expect(await initMonitoring({ dsn: '', load })).toBe(false)
    expect(load).not.toHaveBeenCalled()
    expect(() => captureError(new Error('x'))).not.toThrow()
  })

  it('con DSN: sin PII y con el limpiador', async () => {
    const sdk = { init: vi.fn(), captureException: vi.fn() }
    expect(await initMonitoring({ dsn: 'https://k@o1.ingest.sentry.io/1', load: async () => sdk })).toBe(true)
    const opts = sdk.init.mock.calls[0][0]
    expect(opts.sendDefaultPii).toBe(false)
    expect(opts.beforeSend).toBe(scrubEvent)
    expect(opts.tracesSampleRate).toBeUndefined()
    expect(opts.integrations).toBeUndefined() // sin replay ni tracing agregados

    const err = new Error('boom')
    captureError(err, { componentStack: '\n at Foo' })
    expect(sdk.captureException).toHaveBeenCalledWith(err, { contexts: { react: { componentStack: '\n at Foo' } } })
  })

  it('si el SDK no carga, la app sigue', async () => {
    expect(await initMonitoring({ dsn: 'x', load: async () => { throw new Error('offline') } })).toBe(false)
  })
})
