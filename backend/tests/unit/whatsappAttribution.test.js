// Atribución del origen de las conversaciones de WhatsApp: el criterio puro
// (lib/whatsappAttribution.js) y los efectos (services/whatsappAttribution.service.js).
jest.mock('../../src/lib/prisma', () => ({
  whatsappClick: { create: jest.fn(), findUnique: jest.fn() },
  whatsappConversation: { updateMany: jest.fn(), findFirst: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const {
  generateCode, extractRefCode, stripRefCode, normalizeClickParams, classifyClick,
  normalizeReferral, resolveAttribution, canOverwrite, presentAttribution, CODE_ALPHABET,
} = require('../../src/lib/whatsappAttribution')
const {
  buildWhatsappUrl, recordClick, attributeInboundMessage, attributionForContact, clickToChatPhone,
} = require('../../src/services/whatsappAttribution.service')
const { LEAD_ORIGIN_KEYS } = require('../../src/lib/salesCatalog')

beforeEach(() => jest.clearAllMocks())

describe('código corto', () => {
  it('genera 5 caracteres del alfabeto sin ambiguos', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateCode()
      expect(code).toHaveLength(5)
      for (const ch of code) expect(CODE_ALPHABET).toContain(ch)
    }
    expect(CODE_ALPHABET).not.toMatch(/[0O1IL]/)
  })

  it('encuentra "(ref: XXXXX)" aunque el contacto cambie mayúsculas o espacios', () => {
    expect(extractRefCode('Hola! Quería hacer una consulta. (ref: AB3CD)')).toBe('AB3CD')
    expect(extractRefCode('hola (Ref:ab3cd) gracias')).toBe('AB3CD')
    expect(extractRefCode('( REF : XY9Z )')).toBe('XY9Z')
    expect(extractRefCode('hola, ref AB3CD')).toBeNull()
    expect(extractRefCode(null)).toBeNull()
  })

  it('stripRefCode lo saca del texto (lo que lee el bot)', () => {
    expect(stripRefCode('Hola! Quería consultar (ref: AB3CD)')).toBe('Hola! Quería consultar')
    expect(stripRefCode('Hola (REF: AB3CD) gracias')).toBe('Hola gracias')
    expect(stripRefCode(null)).toBeNull()
  })
})

describe('classifyClick', () => {
  const cases = [
    ['gclid → google_ads', { gclid: 'abc' }, 'google_ads'],
    ['gbraid → google_ads', { gbraid: 'abc' }, 'google_ads'],
    ['wbraid → google_ads', { wbraid: 'abc' }, 'google_ads'],
    ['cpc + google → google_ads', { utmSource: 'Google', utmMedium: 'CPC' }, 'google_ads'],
    ['gclid gana aunque el referrer sea google', { gclid: 'x', referrer: 'https://www.google.com/' }, 'google_ads'],
    ['cpc + facebook → meta_ads', { utmSource: 'facebook', utmMedium: 'cpc' }, 'meta_ads'],
    ['paid_social + instagram → meta_ads', { utmSource: 'ig', utmMedium: 'paid_social', fbclid: 'x' }, 'meta_ads'],
    ['utm_medium=email → email', { utmSource: 'mailchimp', utmMedium: 'email' }, 'email'],
    ['utm_source=newsletter → email', { utmSource: 'newsletter' }, 'email'],
    ['referrer google sin anuncio → organico', { referrer: 'https://www.google.com.ar/' }, 'organico'],
    ['referrer bing → organico', { referrer: 'https://www.bing.com/search?q=x' }, 'organico'],
    ['utm_medium=organic → organico', { utmSource: 'google', utmMedium: 'organic' }, 'organico'],
    ['referrer instagram → redes_sociales', { referrer: 'https://l.instagram.com/?u=x' }, 'redes_sociales'],
    ['referrer linkedin → redes_sociales', { referrer: 'https://www.linkedin.com/' }, 'redes_sociales'],
    ['utm_source tiktok sin pago → redes_sociales', { utmSource: 'tiktok', utmMedium: 'bio' }, 'redes_sociales'],
    ['fbclid sin señal de pago → redes_sociales', { fbclid: 'x' }, 'redes_sociales'],
    ['sin señales → sitio_web', {}, 'sitio_web'],
    ['referrer desconocido → sitio_web', { referrer: 'https://blog.ejemplo.com/nota' }, 'sitio_web'],
  ]
  it.each(cases)('%s', (_label, click, expected) => {
    expect(classifyClick(click)).toBe(expected)
  })

  it('todo lo que devuelve es un origen válido de Lead', () => {
    for (const [, click] of cases) expect(LEAD_ORIGIN_KEYS).toContain(classifyClick(click))
    expect(LEAD_ORIGIN_KEYS).toContain('directo_desconocido')
  })
})

describe('normalizeClickParams', () => {
  it('lee utm_* y los ids de clic, acota los largos y descarta vacíos', () => {
    const p = normalizeClickParams({
      utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'verano', gclid: 'g1',
      fbclid: '', referrer: 'https://google.com/', landing: 'https://cliente.com/?x=1', utm_term: 'x'.repeat(900),
    })
    expect(p).toMatchObject({ utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'verano', gclid: 'g1', fbclid: null })
    expect(p.landingPage).toBe('https://cliente.com/?x=1')
    expect(p.utmTerm).toHaveLength(500)
  })

  it('un parámetro repetido toma el primero', () => {
    expect(normalizeClickParams({ utm_source: ['a', 'b'] }).utmSource).toBe('a')
  })
})

describe('resolveAttribution', () => {
  const referral = {
    source_type: 'ad', source_id: '120200', source_url: 'https://fb.me/abc',
    headline: 'Promo verano', body: 'Escribinos', ctwa_clid: 'clid123',
  }

  it('referral de Meta → meta_ads con el detalle del anuncio', () => {
    const a = resolveAttribution({ referral, click: null, allowFallback: true })
    expect(a.origin).toBe('meta_ads')
    expect(a.source).toBe('meta_referral')
    expect(a.detail).toMatchObject({ kind: 'meta_referral', sourceType: 'ad', sourceId: '120200', headline: 'Promo verano', ctwaClid: 'clid123' })
  })

  it('el referral gana sobre un código de clic', () => {
    const a = resolveAttribution({ referral, click: { id: 3, code: 'AAAAA', gclid: 'x' }, allowFallback: true })
    expect(a.origin).toBe('meta_ads')
  })

  it('clic → origen clasificado, detalle con la campaña y el clic vinculado', () => {
    const click = { id: 9, code: 'AB3CD', utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'verano', gclid: 'g', landingPage: 'https://c.com', createdAt: new Date('2026-12-01') }
    const a = resolveAttribution({ referral: null, click, allowFallback: true })
    expect(a).toMatchObject({ origin: 'google_ads', source: 'click', clickId: 9 })
    expect(a.detail).toMatchObject({ kind: 'click', code: 'AB3CD', utmCampaign: 'verano', gclid: 'g', landingPage: 'https://c.com' })
    expect(a.detail).not.toHaveProperty('fbclid')
  })

  it('sin nada: directo_desconocido solo si se permite (conversación nueva)', () => {
    expect(resolveAttribution({ referral: null, click: null, allowFallback: true }).origin).toBe('directo_desconocido')
    expect(resolveAttribution({ referral: null, click: null, allowFallback: false })).toBeNull()
  })

  it('un referral vacío no cuenta', () => {
    expect(normalizeReferral({})).toBeNull()
    expect(resolveAttribution({ referral: {}, click: null, allowFallback: false })).toBeNull()
  })
})

describe('canOverwrite / presentAttribution', () => {
  it('nunca pisa una corrección manual; solo reemplaza directo_desconocido', () => {
    expect(canOverwrite({ attributionOrigin: null, attributionManual: false })).toBe(true)
    expect(canOverwrite({ attributionOrigin: 'directo_desconocido', attributionManual: false })).toBe(true)
    expect(canOverwrite({ attributionOrigin: 'google_ads', attributionManual: false })).toBe(false)
    expect(canOverwrite({ attributionOrigin: 'directo_desconocido', attributionManual: true })).toBe(false)
  })

  it('presentAttribution: null sin origen', () => {
    expect(presentAttribution({ attributionOrigin: null })).toBeNull()
    expect(presentAttribution({ attributionOrigin: 'email', attributionSource: 'click', attributionManual: false, attributionDetail: { kind: 'click' } }))
      .toMatchObject({ origin: 'email', source: 'click', manual: false, detail: { kind: 'click' } })
  })
})

describe('link a wa.me', () => {
  it('usa el número configurado o el visible de la cuenta, solo dígitos', () => {
    expect(clickToChatPhone({ clickToChatPhone: null, displayPhoneNumber: '+54 9 261 555-1234' })).toBe('5492615551234')
    expect(clickToChatPhone({ clickToChatPhone: '5491100000000', displayPhoneNumber: '+54 261' })).toBe('5491100000000')
    expect(clickToChatPhone({ displayPhoneNumber: null })).toBeNull()
  })

  it('agrega "(ref: CÓDIGO)" al mensaje configurado; el texto del botón original lo reemplaza', () => {
    const account = { displayPhoneNumber: '+5492615551234', clickToChatMessage: 'Hola Bliss' }
    const url = new URL(buildWhatsappUrl(account, 'AB3CD'))
    expect(url.origin + url.pathname).toBe('https://wa.me/5492615551234')
    expect(url.searchParams.get('text')).toBe('Hola Bliss (ref: AB3CD)')
    expect(new URL(buildWhatsappUrl(account, 'AB3CD', 'Quiero el plan Pro')).searchParams.get('text')).toBe('Quiero el plan Pro (ref: AB3CD)')
    expect(new URL(buildWhatsappUrl(account, null)).searchParams.get('text')).toBe('Hola Bliss')
  })

  it('sin número no hay link', () => {
    expect(buildWhatsappUrl({ displayPhoneNumber: null }, 'AB3CD')).toBeNull()
  })
})

describe('recordClick', () => {
  it('reintenta con otro código si choca con el único por workspace', async () => {
    prisma.whatsappClick.create
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }))
      .mockImplementationOnce(({ data }) => Promise.resolve({ id: 1, ...data }))
    const click = await recordClick({ workspaceId: 5, params: { utmSource: 'google' }, userAgent: 'Mozilla' })
    expect(prisma.whatsappClick.create).toHaveBeenCalledTimes(2)
    expect(click).toMatchObject({ workspaceId: 5, utmSource: 'google', userAgent: 'Mozilla' })
    expect(click.code).toHaveLength(5)
  })

  it('otro error no se traga', async () => {
    prisma.whatsappClick.create.mockRejectedValueOnce(new Error('db caída'))
    await expect(recordClick({ workspaceId: 5, params: {} })).rejects.toThrow('db caída')
  })
})

describe('attributeInboundMessage', () => {
  const conv = (over = {}) => ({ id: 77, attributionOrigin: null, attributionManual: false, ...over })

  it('conversación nueva con código válido → vincula el clic', async () => {
    prisma.whatsappClick.findUnique.mockResolvedValue({ id: 4, code: 'AB3CD', workspaceId: 1, utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'verano' })
    const a = await attributeInboundMessage({ workspaceId: 1, conversation: conv(), isNew: true, event: { text: 'Hola (ref: ab3cd)' } })
    expect(prisma.whatsappClick.findUnique).toHaveBeenCalledWith({ where: { workspaceId_code: { workspaceId: 1, code: 'AB3CD' } } })
    expect(a.origin).toBe('google_ads')
    expect(prisma.whatsappConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 77, attributionManual: false },
      data: expect.objectContaining({ attributionOrigin: 'google_ads', attributionSource: 'click', attributionClickId: 4 }),
    })
  })

  it('el código también se busca en el caption de un adjunto', async () => {
    prisma.whatsappClick.findUnique.mockResolvedValue({ id: 4, code: 'AB3CD', utmMedium: 'email' })
    const a = await attributeInboundMessage({ workspaceId: 1, conversation: conv(), isNew: true, event: { text: null, mediaCaption: 'mirá (ref: AB3CD)' } })
    expect(a.origin).toBe('email')
  })

  it('conversación nueva con referral de Meta → meta_ads', async () => {
    const a = await attributeInboundMessage({
      workspaceId: 1, conversation: conv(), isNew: true,
      event: { text: 'Hola', referral: { source_type: 'ad', source_id: '1', headline: 'Promo' } },
    })
    expect(a.origin).toBe('meta_ads')
    expect(prisma.whatsappClick.findUnique).not.toHaveBeenCalled()
  })

  it('conversación nueva sin señales → directo_desconocido; código inexistente también', async () => {
    prisma.whatsappClick.findUnique.mockResolvedValue(null)
    const a = await attributeInboundMessage({ workspaceId: 1, conversation: conv(), isNew: true, event: { text: 'hola (ref: ZZZZZ)' } })
    expect(a.origin).toBe('directo_desconocido')
    expect(prisma.whatsappConversation.updateMany.mock.calls[0][0].data).toMatchObject({ attributionSource: 'none', attributionClickId: null })
  })

  it('conversación existente sin señal: no la toca (una charla vieja no pasa a directo)', async () => {
    const a = await attributeInboundMessage({ workspaceId: 1, conversation: conv(), isNew: false, event: { text: 'hola de nuevo' } })
    expect(a).toBeNull()
    expect(prisma.whatsappConversation.updateMany).not.toHaveBeenCalled()
  })

  it('una señal real reemplaza un directo_desconocido automático', async () => {
    prisma.whatsappClick.findUnique.mockResolvedValue({ id: 4, code: 'AB3CD', referrer: 'https://www.google.com/' })
    const a = await attributeInboundMessage({ workspaceId: 1, conversation: conv({ attributionOrigin: 'directo_desconocido' }), isNew: false, event: { text: '(ref: AB3CD)' } })
    expect(a.origin).toBe('organico')
  })

  it('no pisa una atribución real ni una corrección manual', async () => {
    prisma.whatsappClick.findUnique.mockResolvedValue({ id: 4, code: 'AB3CD', gclid: 'x' })
    expect(await attributeInboundMessage({ workspaceId: 1, conversation: conv({ attributionOrigin: 'meta_ads' }), isNew: false, event: { text: '(ref: AB3CD)' } })).toBeNull()
    expect(await attributeInboundMessage({ workspaceId: 1, conversation: conv({ attributionOrigin: 'directo_desconocido', attributionManual: true }), isNew: false, event: { text: '(ref: AB3CD)' } })).toBeNull()
    expect(prisma.whatsappConversation.updateMany).not.toHaveBeenCalled()
  })

  it('un error de DB no rompe el webhook', async () => {
    prisma.whatsappClick.findUnique.mockRejectedValue(new Error('db'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(attributeInboundMessage({ workspaceId: 1, conversation: conv(), isNew: true, event: { text: '(ref: AB3CD)' } })).resolves.toBeNull()
    console.error.mockRestore()
  })
})

describe('attributionForContact', () => {
  it('devuelve origen + detalle de la conversación del contacto', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue({ attributionOrigin: 'google_ads', attributionDetail: { kind: 'click', gclid: 'g' } })
    expect(await attributionForContact(1, 3)).toEqual({ origin: 'google_ads', originDetail: { kind: 'click', gclid: 'g' } })
    expect(prisma.whatsappConversation.findFirst.mock.calls[0][0].where).toMatchObject({ workspaceId: 1, contactId: 3, attributionOrigin: { not: null } })
  })

  it('sin conversación atribuida o sin contacto: null', async () => {
    prisma.whatsappConversation.findFirst.mockResolvedValue(null)
    expect(await attributionForContact(1, 3)).toBeNull()
    expect(await attributionForContact(1, null)).toBeNull()
  })
})
