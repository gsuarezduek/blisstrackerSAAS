// Link de seguimiento de WhatsApp (sin auth): guarda el clic, redirige a wa.me
// con "(ref: CÓDIGO)" y sirve el snippet para el sitio del cliente.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
  whatsappAccount: { findFirst: jest.fn() },
  whatsappClick:   { create: jest.fn() },
}))

const request = require('supertest')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, disabledFeatureKeys: '[]' })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'whatsapp', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.whatsappAccount.findFirst.mockResolvedValue({ id: 2, displayPhoneNumber: '+54 9 261 555-1234', clickToChatPhone: null, clickToChatMessage: 'Hola Bliss!' })
  prisma.whatsappClick.create.mockImplementation(({ data }) => Promise.resolve({ id: 10, createdAt: new Date(), ...data }))
})

describe('GET /api/public/wa/:slug', () => {
  it('guarda el clic con UTM/gclid/referrer y redirige a wa.me con el código', async () => {
    const res = await request(app)
      .get('/api/public/wa/bliss')
      .query({ utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'verano', gclid: 'G-1', referrer: 'https://www.google.com/', landing: 'https://cliente.com/servicios' })
      .set('User-Agent', BROWSER_UA)

    expect(res.status).toBe(302)
    expect(res.headers['cache-control']).toBe('no-store')
    const data = prisma.whatsappClick.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      workspaceId: 1, utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'verano', gclid: 'G-1',
      referrer: 'https://www.google.com/', landingPage: 'https://cliente.com/servicios', userAgent: BROWSER_UA,
    })
    const target = new URL(res.headers.location)
    expect(target.origin + target.pathname).toBe('https://wa.me/5492615551234')
    expect(target.searchParams.get('text')).toBe(`Hola Bliss! (ref: ${data.code})`)
  })

  it('sin snippet, la página de aterrizaje es el Referer del clic', async () => {
    await request(app).get('/api/public/wa/bliss').set('User-Agent', BROWSER_UA).set('Referer', 'https://cliente.com/contacto')
    expect(prisma.whatsappClick.create.mock.calls[0][0].data).toMatchObject({ landingPage: 'https://cliente.com/contacto', referrer: null })
  })

  it('un referrer del mismo sitio no cuenta como origen', async () => {
    await request(app).get('/api/public/wa/bliss')
      .query({ referrer: 'https://cliente.com/', landing: 'https://cliente.com/precios' })
      .set('User-Agent', BROWSER_UA)
    expect(prisma.whatsappClick.create.mock.calls[0][0].data.referrer).toBeNull()
  })

  it('`msg` (texto del botón original) reemplaza el mensaje configurado', async () => {
    const res = await request(app).get('/api/public/wa/bliss').query({ msg: 'Quiero el plan Pro' }).set('User-Agent', BROWSER_UA)
    expect(new URL(res.headers.location).searchParams.get('text')).toMatch(/^Quiero el plan Pro \(ref: [A-Z0-9]{5}\)$/)
  })

  it('un crawler / previsualizador sigue el link pero no guarda clic ni código', async () => {
    const res = await request(app).get('/api/public/wa/bliss').set('User-Agent', 'facebookexternalhit/1.1')
    expect(res.status).toBe(302)
    expect(prisma.whatsappClick.create).not.toHaveBeenCalled()
    expect(new URL(res.headers.location).searchParams.get('text')).toBe('Hola Bliss!')
  })

  it('404 si el workspace no existe, no tiene WhatsApp habilitado o no conectó número', async () => {
    prisma.workspace.findUnique.mockResolvedValueOnce(null)
    expect((await request(app).get('/api/public/wa/nadie').set('User-Agent', BROWSER_UA)).status).toBe(404)

    prisma.featureFlag.findUnique.mockResolvedValueOnce({ key: 'whatsapp', enabledGlobally: false, enabledWorkspaceIds: '[]' })
    expect((await request(app).get('/api/public/wa/bliss').set('User-Agent', BROWSER_UA)).status).toBe(404)

    prisma.whatsappAccount.findFirst.mockResolvedValueOnce(null)
    expect((await request(app).get('/api/public/wa/bliss').set('User-Agent', BROWSER_UA)).status).toBe(404)

    expect(prisma.whatsappClick.create).not.toHaveBeenCalled()
  })

  it('opt-out del workspace también lo apaga', async () => {
    prisma.workspace.findUnique.mockResolvedValueOnce({ id: 1, disabledFeatureKeys: '["whatsapp"]' })
    expect((await request(app).get('/api/public/wa/bliss').set('User-Agent', BROWSER_UA)).status).toBe(404)
  })

  it('un slug con caracteres de host no llega a la DB', async () => {
    const res = await request(app).get('/api/public/wa/Evil.com').set('User-Agent', BROWSER_UA)
    expect(res.status).toBe(404)
    expect(prisma.workspace.findUnique).not.toHaveBeenCalled()
  })
})

describe('GET /api/public/wa/:slug/snippet.js', () => {
  it('sirve JS cargable desde otro dominio con el endpoint del workspace', async () => {
    const res = await request(app).get('/api/public/wa/bliss/snippet.js')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/application\/javascript/)
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(res.text).toContain('/api/public/wa/bliss"')
    expect(res.text).toContain("sessionStorage")
    // Es JS válido.
    expect(() => new Function(res.text)).not.toThrow()
  })

  it('sin cuenta conectada sirve solo la parte del formulario (sin endpoint de WhatsApp)', async () => {
    prisma.whatsappAccount.findFirst.mockResolvedValueOnce(null)
    const res = await request(app).get('/api/public/wa/bliss/snippet.js')
    expect(res.status).toBe(200)
    expect(res.text).toContain('var ENDPOINT = null;')
    expect(() => new Function(res.text)).not.toThrow()
  })

  it('workspace inexistente: un comentario, no un error que rompa el sitio', async () => {
    prisma.workspace.findUnique.mockResolvedValue(null)
    const res = await request(app).get('/api/public/wa/nada/snippet.js')
    expect(res.status).toBe(200)
    expect(res.text).toMatch(/^\/\*/)
  })
})
