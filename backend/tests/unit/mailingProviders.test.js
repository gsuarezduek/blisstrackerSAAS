// Proveedores de Mailing: qué errores se reintentan, cuáles invalidan la
// configuración, y que el SMTP no pueda apuntar a la red interna (SSRF).
jest.mock('dns', () => ({ promises: { lookup: jest.fn() } }))
const dns = require('dns').promises
const resend = require('../../src/services/mailing/providers/resend')
const smtp = require('../../src/services/mailing/providers/smtp')

describe('resend.classify', () => {
  it('auth/permisos invalidan la configuración entera', () => {
    expect(resend.classify({ statusCode: 401, name: 'missing_api_key' })).toMatchObject({ fatal: true, retryable: false })
    expect(resend.classify({ statusCode: 403, name: 'validation_error' })).toMatchObject({ fatal: true })
  })
  it('rate limit, 5xx y errores de red se reintentan', () => {
    expect(resend.classify({ statusCode: 429, name: 'rate_limit_exceeded' })).toMatchObject({ retryable: true, fatal: false })
    expect(resend.classify({ statusCode: 500, name: 'application_error' })).toMatchObject({ retryable: true })
    expect(resend.classify({ statusCode: null, name: 'application_error' })).toMatchObject({ retryable: true })
  })
  it('un 422 de validación es permanente pero no fatal', () => {
    expect(resend.classify({ statusCode: 422, name: 'validation_error' })).toEqual({ retryable: false, fatal: false })
  })
})

describe('resend: cuota del plan', () => {
  it('la cuota agotada se reintenta y dice cuál fue (no es fatal ni culpa del destinatario)', () => {
    expect(resend.classify({ statusCode: 429, name: 'daily_quota_exceeded' })).toEqual({ retryable: true, fatal: false, quota: 'daily' })
    expect(resend.classify({ statusCode: 429, name: 'monthly_quota_exceeded' })).toEqual({ retryable: true, fatal: false, quota: 'monthly' })
  })

  it('parseUsage deduce el plan: tope diario solo en el gratuito', () => {
    const free = resend.parseUsage({
      emails: {
        daily: { used: 10, limit: 100, resets_at: '2026-12-05T00:00:00.000Z' },
        monthly: { used: 1240, limit: 3000, resets_at: '2027-01-01T00:00:00.000Z' },
      },
    })
    expect(free).toEqual({
      plan: 'free',
      daily: { limit: 100, used: 10, resetsAt: '2026-12-05T00:00:00.000Z' },
      monthly: { limit: 3000, used: 1240, resetsAt: '2027-01-01T00:00:00.000Z' },
    })
    const pro = resend.parseUsage({ emails: { daily: { used: 900, limit: null }, monthly: { used: 20000, limit: 50000 } } })
    expect(pro).toMatchObject({ plan: 'paid', daily: { limit: null, used: 900 }, monthly: { limit: 50000, used: 20000 } })
  })

  describe('usage()', () => {
    const realFetch = global.fetch
    afterEach(() => { global.fetch = realFetch })

    it('lee GET /usage con la key del cliente', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true, status: 200,
        json: async () => ({ emails: { daily: { used: 1, limit: null }, monthly: { used: 5, limit: 50000 } } }),
      })
      const r = await resend.usage({ apiKey: 're_test_123456789' })
      expect(global.fetch).toHaveBeenCalledWith('https://api.resend.com/usage', expect.objectContaining({
        headers: { Authorization: 'Bearer re_test_123456789' },
      }))
      expect(r).toMatchObject({ ok: true, usage: { plan: 'paid', monthly: { limit: 50000 } } })
    })

    it('con una key de solo envío no rompe: avisa que es restringida', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false, status: 401,
        json: async () => ({ name: 'restricted_api_key', message: 'This API key is restricted to only send emails' }),
      })
      expect(await resend.usage({ apiKey: 're_test_123456789' })).toMatchObject({ ok: false, restricted: true })
    })

    it('un error de red vuelve como ok:false, no como excepción', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET'))
      expect(await resend.usage({ apiKey: 're_test_123456789' })).toEqual({ ok: false, error: 'ECONNRESET' })
    })
  })
})

describe('smtp.classify', () => {
  it('4xx temporal, 5xx permanente, EAUTH fatal, conexión caída corta el lote', () => {
    expect(smtp.classify({ responseCode: 451 })).toMatchObject({ retryable: true, fatal: false })
    expect(smtp.classify({ responseCode: 550 })).toEqual({ retryable: false, fatal: false })
    expect(smtp.classify({ code: 'EAUTH', responseCode: 535 })).toMatchObject({ fatal: true })
    expect(smtp.classify({ code: 'ECONNECTION' })).toMatchObject({ retryable: true, abort: true })
  })

  it('una dirección que nodemailer rechaza (EENVELOPE) falla solo ese mensaje, sin cortar el lote', async () => {
    expect(smtp.classify({ code: 'EENVELOPE' })).toEqual({ retryable: false, fatal: false })
    // Con nodemailer real: la dirección se rechaza antes de conectar.
    const nodemailer = jest.requireActual('nodemailer')
    const t = nodemailer.createTransport({ host: '127.0.0.1', port: 1, connectionTimeout: 200 })
    const err = await t.sendMail({ from: '"Bliss" <f@example.com>', to: 'a@b.com texto', subject: 's', text: 't' }).catch(e => e)
    expect(err.code).toBe('EENVELOPE')
    expect(smtp.classify(err).abort).toBeUndefined()
  })
})

describe('smtp.assertPublicSmtpHost', () => {
  beforeEach(() => dns.lookup.mockReset())

  it('rechaza puertos fuera de los de SMTP', async () => {
    await expect(smtp.assertPublicSmtpHost('smtp.x.com', 6379)).rejects.toThrow(/Puerto/)
  })
  it('rechaza hosts locales e IPs privadas', async () => {
    await expect(smtp.assertPublicSmtpHost('localhost', 587)).rejects.toThrow()
    await expect(smtp.assertPublicSmtpHost('10.0.0.5', 587)).rejects.toThrow(/privada/)
    await expect(smtp.assertPublicSmtpHost('169.254.169.254', 25)).rejects.toThrow(/privada/)
  })
  it('rechaza un dominio que resuelve a una IP privada', async () => {
    dns.lookup.mockResolvedValue([{ address: '192.168.1.10' }])
    await expect(smtp.assertPublicSmtpHost('mail.trampa.com', 587)).rejects.toThrow(/privada/)
  })
  it('acepta un host público', async () => {
    dns.lookup.mockResolvedValue([{ address: '142.250.0.108' }])
    await expect(smtp.assertPublicSmtpHost('smtp.gmail.com', 587)).resolves.toBeUndefined()
  })
})
