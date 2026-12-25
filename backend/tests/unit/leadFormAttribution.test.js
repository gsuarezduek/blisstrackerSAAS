// Origen de un lead del formulario web a partir de sus campos ocultos, y el
// script del sitio que los completa (mismo script que el link de WhatsApp).
const { formAttribution } = require('../../src/controllers/ventas/publicLeadIntake.controller')
const { buildSnippet } = require('../../src/controllers/whatsapp/clickToChatPublic.controller')

const NOW = new Date('2026-12-25T15:00:00Z')

describe('formAttribution', () => {
  it('sin campos ocultos (o vacíos): sitio_web sin detalle, como siempre', () => {
    expect(formAttribution({ name: 'Ana' }, NOW)).toEqual({ origin: 'sitio_web', detail: null })
    expect(formAttribution({ form_submit_data: { nombre: 'Ana', utm_source: '', gclid: ' ' } }, NOW))
      .toEqual({ origin: 'sitio_web', detail: null })
  })

  it('gclid dentro de form_submit_data (WP Webhooks) → google_ads con el detalle', () => {
    const r = formAttribution({ form_submit_data: { nombre: 'Ana', gclid: 'G-1', utm_campaign: 'verano', bt_landing: 'https://blissmkt.ar/servicios' } }, NOW)
    expect(r.origin).toBe('google_ads')
    expect(r.detail).toEqual({
      kind: 'form', submittedAt: NOW.toISOString(),
      gclid: 'G-1', utmCampaign: 'verano', landingPage: 'https://blissmkt.ar/servicios',
    })
  })

  it('body plano con UTM de email → email', () => {
    expect(formAttribution({ name: 'Ana', utm_source: 'newsletter', utm_medium: 'email' }, NOW).origin).toBe('email')
  })

  it('referrer de buscador → organico; uno del propio sitio no cuenta', () => {
    expect(formAttribution({ form_submit_data: { bt_referrer: 'https://www.google.com/', bt_landing: 'https://blissmkt.ar/' } }, NOW).origin).toBe('organico')
    const own = formAttribution({ form_submit_data: { bt_referrer: 'https://blissmkt.ar/blog', bt_landing: 'https://blissmkt.ar/' } }, NOW)
    expect(own.origin).toBe('sitio_web')
    expect(own.detail.referrer).toBeUndefined()
    expect(own.detail.landingPage).toBe('https://blissmkt.ar/')
  })

  it('referrer de una red → redes_sociales', () => {
    expect(formAttribution({ form_submit_data: { bt_referrer: 'https://l.instagram.com/' } }, NOW).origin).toBe('redes_sociales')
  })
})

// DOM mínimo: suficiente para correr el snippet sin jsdom.
function runSnippet(endpoint, { search = '', referrer = '', inputs = [] } = {}) {
  const listeners = {}
  const store = {}
  const els = inputs.map(([name, value]) => ({ name, value: value || '' }))
  const document = {
    readyState: 'complete',
    referrer,
    addEventListener: (type, fn) => { listeners[type] = fn },
    querySelectorAll: (sel) => {
      const m = sel.match(/^input\[name="([^"]+)"\]$/)
      return m ? els.filter(e => e.name === m[1]) : []
    },
  }
  const win = {}
  const sessionStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v } }
  const location = { search, href: `https://blissmkt.ar/${search}`, hostname: 'blissmkt.ar' }
  new Function('window', 'document', 'sessionStorage', 'location', buildSnippet(endpoint))(win, document, sessionStorage, location)
  return { els, win, listeners, value: name => els.find(e => e.name === name)?.value }
}

describe('snippet: campos ocultos del formulario', () => {
  it('completa utm_*, gclid, bt_referrer y bt_landing con la primera visita', () => {
    const r = runSnippet('https://api/x', {
      search: '?utm_source=google&utm_medium=cpc&gclid=G-9',
      referrer: 'https://www.google.com/',
      inputs: [['utm_source'], ['utm_medium'], ['gclid'], ['fbclid'], ['bt_referrer'], ['bt_landing']],
    })
    expect(r.value('utm_source')).toBe('google')
    expect(r.value('utm_medium')).toBe('cpc')
    expect(r.value('gclid')).toBe('G-9')
    expect(r.value('fbclid')).toBe('')
    expect(r.value('bt_referrer')).toBe('https://www.google.com/')
    expect(r.value('bt_landing')).toBe('https://blissmkt.ar/?utm_source=google&utm_medium=cpc&gclid=G-9')
  })

  it('no pisa un valor que ya puso el sitio', () => {
    const r = runSnippet('https://api/x', { search: '?utm_source=google', inputs: [['utm_source', 'manual']] })
    expect(r.value('utm_source')).toBe('manual')
  })

  it('sin endpoint (sin WhatsApp) igual completa el formulario y no reescribe links', () => {
    const r = runSnippet(null, { search: '?utm_campaign=bio', inputs: [['utm_campaign']] })
    expect(r.value('utm_campaign')).toBe('bio')
    expect(r.listeners.click).toBeUndefined()
    expect(r.win.BlissTrackerWhatsapp.url('hola')).toBeNull()
  })
})
