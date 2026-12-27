const { scrubEvent, scrubBreadcrumb, scrubString } = require('../../src/lib/monitoringScrub')

// Monitoreo (auditoría 9.1): a Sentry no le llegan datos personales ni secretos.
describe('monitoringScrub', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOjF9abc.c2lnbmF0dXJlc2lnbmF0dXJl'

  test('saca cuerpo, headers, cookies y query del request', () => {
    const out = scrubEvent({
      request: {
        method: 'POST', url: 'https://api.blisstracker.app/api/x?token=abc#f',
        data: { password: 'p' }, headers: { authorization: 'Bearer x' }, cookies: { s: 1 }, query_string: 'token=abc',
      },
    })
    expect(out.request).toEqual({ method: 'POST', url: 'https://api.blisstracker.app/api/x' })
  })

  test('del usuario solo queda el id', () => {
    expect(scrubEvent({ user: { id: 7, email: 'a@b.com', ip_address: '1.2.3.4', username: 'Ana' } }).user).toEqual({ id: '7' })
    expect(scrubEvent({ user: { email: 'a@b.com' } }).user).toBeUndefined()
  })

  test('tacha emails, JWTs y Bearer en mensajes y excepciones', () => {
    expect(scrubString(`fallo para ana.perez@gmail.com con ${JWT} y Bearer xyz.123`))
      .toBe('fallo para [email] con [token] y Bearer [token]')
    const out = scrubEvent({ exception: { values: [{ type: 'Error', value: 'no existe juan@x.com', stacktrace: { frames: [{ function: 'f', vars: { password: 'p' } }] } }] } })
    expect(out.exception.values[0].value).toBe('no existe [email]')
    expect(out.exception.values[0].stacktrace.frames[0]).toEqual({ function: 'f' })
  })

  test('claves sensibles en extra/contexts se filtran, a cualquier profundidad', () => {
    const out = scrubEvent({ extra: { body: { user: { email: 'x@y.com', name: 'ok' }, apiKey: 'k', items: [{ cuit: '20-1' }] } } })
    expect(out.extra.body.user).toEqual({ email: '[filtrado]', name: 'ok' })
    expect(out.extra.body.apiKey).toBe('[filtrado]')
    expect(out.extra.body.items[0].cuit).toBe('[filtrado]')
  })

  test('breadcrumbs: URL sin query y mensajes limpios', () => {
    const crumb = scrubBreadcrumb({ category: 'http', message: 'login de a@b.com', data: { url: '/api/public/x?token=secreto', method: 'GET' } })
    expect(crumb.message).toBe('login de [email]')
    expect(crumb.data).toEqual({ url: '/api/public/x', method: 'GET' })
  })
})

describe('monitoring', () => {
  const monitoring = require('../../src/lib/monitoring')
  const fakeSdk = () => {
    const scope = { setTags: jest.fn(), setTag: jest.fn(), setUser: jest.fn(), setContext: jest.fn() }
    return { scope, init: jest.fn(), withScope: jest.fn(fn => fn(scope)), captureException: jest.fn(), close: jest.fn(async () => true) }
  }
  afterEach(() => monitoring._reset())

  test('sin DSN queda apagado y captureError no hace nada', async () => {
    expect(monitoring.initMonitoring({ dsn: '' })).toBe(false)
    expect(() => monitoring.captureError(new Error('x'))).not.toThrow()
    await expect(monitoring.flushMonitoring()).resolves.toBeUndefined()
  })

  test('con DSN: sin PII, sin OpenTelemetry y sin las integraciones que tocan la salida del proceso', () => {
    const sdk = fakeSdk()
    expect(monitoring.initMonitoring({ dsn: 'https://k@o1.ingest.sentry.io/1', sdk })).toBe(true)
    const opts = sdk.init.mock.calls[0][0]
    expect(opts.sendDefaultPii).toBe(false)
    expect(opts.skipOpenTelemetrySetup).toBe(true)
    expect(opts.tracesSampleRate).toBeUndefined()
    const kept = opts.integrations([{ name: 'OnUncaughtException' }, { name: 'OnUnhandledRejection' }, { name: 'LocalVariablesAsync' }, { name: 'Http' }])
    expect(kept.map(i => i.name)).toEqual(['Http'])
    expect(opts.beforeSend).toBe(scrubEvent)
  })

  test('captureError: ruta sin query, workspace y solo el id del usuario', () => {
    const sdk = fakeSdk()
    monitoring.initMonitoring({ dsn: 'x', sdk })
    const err = new Error('boom')
    monitoring.captureError(err, {
      req: { method: 'GET', baseUrl: '/api/tasks', route: { path: '/:id' }, originalUrl: '/api/tasks/3?token=t', workspace: { id: 5 }, user: { userId: 7, email: 'a@b.com' } },
      tags: { cron: 'x' },
    })
    expect(sdk.scope.setTag).toHaveBeenCalledWith('route', 'GET /api/tasks/:id')
    expect(sdk.scope.setTag).toHaveBeenCalledWith('workspaceId', '5')
    expect(sdk.scope.setUser).toHaveBeenCalledWith({ id: '7' })
    expect(sdk.scope.setContext).toHaveBeenCalledWith('request', { method: 'GET', url: '/api/tasks/3' })
    expect(sdk.captureException).toHaveBeenCalledWith(err)
  })

  test('un SDK que falla no rompe al que reporta', () => {
    const sdk = fakeSdk()
    sdk.withScope.mockImplementation(() => { throw new Error('sdk roto') })
    monitoring.initMonitoring({ dsn: 'x', sdk })
    expect(() => monitoring.captureError(new Error('y'))).not.toThrow()
  })
})

describe('qué llega al monitoreo', () => {
  jest.resetModules()
  test('un 5xx sí, un 4xx no', async () => {
    jest.doMock('../../src/lib/prisma', () => ({}))
    const captureError = jest.fn()
    jest.doMock('../../src/lib/monitoring', () => ({ captureError, initMonitoring: jest.fn(), flushMonitoring: jest.fn() }))
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const request = require('supertest')
    const express = require('express')
    const app = require('../../src/app')
    try {
      // 4xx: un origen fuera de CORS.
      await request(app).options('/api/health').set('Origin', 'https://sitio-ajeno.com').set('Access-Control-Request-Method', 'GET')
      expect(captureError).not.toHaveBeenCalled()

      // 5xx: el mismo manejador de errores de app.js, montado detrás de una ruta que lanza.
      const handler = app._router.stack.at(-1).handle
      const probe = express()
      probe.get('/boom', () => { throw new Error('se rompió') })
      probe.use(handler)
      const res = await request(probe).get('/boom')
      expect(res.status).toBe(500)
      expect(captureError).toHaveBeenCalledTimes(1)
      expect(captureError.mock.calls[0][0].message).toBe('se rompió')
    } finally {
      errSpy.mockRestore(); logSpy.mockRestore()
    }
  })
})
