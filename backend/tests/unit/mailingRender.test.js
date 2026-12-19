// Render de los mails de Mailing: lo que sale del editor por bloques tiene que
// llegar al destinatario sin HTML inyectable, con los links trackeados de forma
// que el redirect público no sea un open redirect, y con el pie de baja siempre.
// TipTap del lado del servidor usa happy-dom (ESM) y Jest no lo parsea: se
// reemplaza por una conversión mínima con la MISMA forma de salida (incluido el
// xmlns que agrega happy-dom), así se prueba el post-proceso que es nuestro.
jest.mock('@tiptap/html/server', () => {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const node = n => {
    if (n.type === 'text') {
      const l = (n.marks || []).find(m => m.type === 'link')
      return l ? `<a target="_blank" rel="noopener noreferrer nofollow" href="${esc(l.attrs.href)}">${esc(n.text)}</a>` : esc(n.text)
    }
    const inner = (n.content || []).map(node).join('')
    return n.type === 'paragraph' ? `<p xmlns="http://www.w3.org/1999/xhtml">${inner}</p>` : inner
  }
  return { generateHTML: doc => (doc.content || []).map(node).join('') }
}, { virtual: false })

const {
  sanitizeBlocks, renderCampaignHtml, renderCampaignText, prepareTracking, personalize,
  normalizeSocialUrl, sanitizeBrandFooter,
} = require('../../src/services/mailing/render')

const textBlock = (content) => ({ type: 'text', doc: { type: 'doc', content } })
const para = (...nodes) => ({ type: 'paragraph', content: nodes })
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) })
const link = href => [{ type: 'link', attrs: { href } }]

describe('sanitizeBlocks', () => {
  it('descarta tipos desconocidos y URLs que no son http(s)/mailto', () => {
    const out = sanitizeBlocks([
      { type: 'script', text: 'x' },
      { type: 'image', url: 'javascript:alert(1)', href: 'data:text/html,x' },
      { type: 'button', label: 'Ir', href: 'mailto:hola@x.com', color: 'red' },
    ])
    expect(out.map(b => b.type)).toEqual(['image', 'button'])
    expect(out[0].url).toBe('')
    expect(out[0].href).toBe('')
    expect(out[1].href).toBe('mailto:hola@x.com')
    expect(out[1].color).toBeNull() // solo #RRGGBB
  })

  it('no acepta algo que no sea un array', () => {
    expect(sanitizeBlocks({ type: 'heading' })).toEqual([])
    expect(sanitizeBlocks(null)).toEqual([])
  })
})

describe('renderCampaignHtml', () => {
  it('escapa el texto de los bloques y neutraliza los links javascript: del texto rico', () => {
    const html = renderCampaignHtml({
      subject: 'S',
      blocks: [
        { type: 'heading', text: '<img src=x onerror=alert(1)>' },
        textBlock([para(t('malo', link('javascript:alert(1)')), t(' bueno', link('https://ok.com')))]),
      ],
    })
    expect(html).not.toMatch(/<img src=x/)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('href="https://ok.com"')
    expect(html).not.toContain('xmlns=')
  })

  it('siempre lleva el pie con la dirección, el link de baja y el pixel', () => {
    const html = renderCampaignHtml({ subject: 'S', blocks: [], senderName: 'ACME', postalAddress: 'Calle 1' })
    expect(html).toContain('Calle 1')
    expect(html).toContain('{{__unsub_url}}')
    expect(html).toContain('{{__open_url}}')
  })
})

describe('prepareTracking', () => {
  it('numera las URLs distintas una sola vez y deja afuera mailto, baja y links con variables', () => {
    const html = renderCampaignHtml({
      subject: 'S',
      blocks: [
        { type: 'button', label: 'A', href: 'https://a.com/?x=1&y=2' },
        { type: 'button', label: 'A otra vez', href: 'https://a.com/?x=1&y=2' },
        { type: 'button', label: 'Mail', href: 'mailto:a@b.com' },
        { type: 'button', label: 'Var', href: 'https://b.com/?ref={{email}}' },
        { type: 'button', label: 'B', href: 'https://b.com/' },
      ],
    })
    const { html: out, links } = prepareTracking(html)
    expect(links).toEqual(['https://a.com/?x=1&y=2', 'https://b.com/'])
    expect(out.match(/\{\{__click:0\}\}/g)).toHaveLength(2)
    expect(out).toContain('href="mailto:a@b.com"')
    expect(out).toContain('{{__unsub_url}}')
  })
})

describe('personalize', () => {
  const tpl = '<p>Hola {{nombre|amigo}} de {{campo.ciudad}}</p><a href="{{__click:0}}">x</a><img src="{{__open_url}}">'

  it('escapa los datos del contacto en HTML (vienen de un CSV o un formulario)', () => {
    const out = personalize(tpl, { contact: { firstName: '<script>', fields: { ciudad: 'Rosario' } }, system: { open_url: 'https://t/o/1', click: i => `https://t/c/1/${i}` } })
    expect(out).toContain('Hola &lt;script&gt; de Rosario')
    expect(out).toContain('href="https://t/c/1/0"')
    expect(out).toContain('src="https://t/o/1"')
  })

  it('usa el valor por defecto si falta el dato, y nada si no hay default', () => {
    const out = personalize(tpl, { contact: {}, system: {} })
    expect(out).toContain('Hola amigo de </p>')
  })

  it('en texto plano no escapa', () => {
    expect(personalize('Hola {{nombre}}', { contact: { firstName: 'Ana & Co' } }, { html: false })).toBe('Hola Ana & Co')
  })
})

describe('renderCampaignText', () => {
  it('arma la versión en texto con los botones como URL y el link de baja', () => {
    const txt = renderCampaignText({
      blocks: [{ type: 'heading', text: 'Novedades' }, textBlock([para(t('Hola'))]), { type: 'button', label: 'Comprar', href: 'https://x.com' }],
      senderName: 'ACME',
    })
    expect(txt).toContain('Novedades')
    expect(txt).toContain('Comprar: https://x.com')
    expect(txt).toContain('Darme de baja: {{__unsub_url}}')
  })
})

describe('redes sociales', () => {
  const ASSETS = 'https://app.test'

  it('normaliza lo que se pega: usuario, dominio, email y WhatsApp', () => {
    expect(normalizeSocialUrl('instagram', '@marca')).toBe('https://www.instagram.com/marca')
    expect(normalizeSocialUrl('tiktok', 'marca')).toBe('https://www.tiktok.com/@marca')
    expect(normalizeSocialUrl('facebook', 'https://facebook.com/marca')).toBe('https://facebook.com/marca')
    expect(normalizeSocialUrl('website', 'cliente.com.ar/tienda')).toBe('https://cliente.com.ar/tienda')
    expect(normalizeSocialUrl('email', 'hola@cliente.com')).toBe('mailto:hola@cliente.com')
    expect(normalizeSocialUrl('whatsapp', '+54 9 11 5555-1234')).toBe('https://wa.me/5491155551234')
  })

  it('rechaza lo que no es un link válido o una red desconocida', () => {
    expect(normalizeSocialUrl('x', 'javascript:alert(1)')).toBeNull()
    expect(normalizeSocialUrl('instagram', 'mailto:a@b.com')).toBeNull()
    expect(normalizeSocialUrl('linkedin', 'marca')).toBeNull() // sin forma única de perfil (in/ o company/)
    expect(normalizeSocialUrl('email', 'no es un mail')).toBeNull()
    expect(normalizeSocialUrl('myspace', 'https://myspace.com')).toBeNull()
  })

  it('el bloque `social` dibuja una fila de íconos PNG con link, y vacío no dibuja nada', () => {
    const [block] = sanitizeBlocks([{ type: 'social', links: [{ network: 'instagram', url: '@marca' }, { network: 'x', url: 'data:x' }], style: 'raro' }])
    expect(block).toMatchObject({ type: 'social', style: 'color', align: 'center', links: [{ network: 'instagram', url: 'https://www.instagram.com/marca' }] })
    const html = renderCampaignHtml({ blocks: [block], assetBase: ASSETS })
    expect(html).toContain('src="https://app.test/mail-icons/color/instagram.png"')
    expect(html).toContain('href="https://www.instagram.com/marca"')
    expect(html).toContain('alt="Instagram"')
    const empty = renderCampaignHtml({ blocks: [{ type: 'social', links: [] }], assetBase: ASSETS })
    expect(empty).not.toContain('mail-icons')
  })

  it('los links de redes se trackean como cualquier otro', () => {
    const html = renderCampaignHtml({ blocks: [{ type: 'social', links: [{ network: 'website', url: 'https://cliente.com' }] }], assetBase: ASSETS })
    const { links } = prepareTracking(html)
    expect(links).toContain('https://cliente.com')
  })
})

describe('pie de marca', () => {
  const ASSETS = 'https://app.test'
  const footer = { signature: 'Ana García\nDirectora', links: [{ network: 'linkedin', url: 'https://linkedin.com/company/acme' }], iconStyle: 'gray', align: 'center' }

  it('sin firma ni links válidos no hay pie', () => {
    expect(sanitizeBrandFooter(null)).toBeNull()
    expect(sanitizeBrandFooter({ signature: { type: 'doc', content: [{ type: 'paragraph' }] }, links: [{ network: 'x', url: '' }] })).toBeNull()
  })

  it('se agrega al final del cuerpo con la firma y los íconos', () => {
    const html = renderCampaignHtml({ blocks: [textBlock([para(t('Cuerpo'))])], brandFooter: footer, assetBase: ASSETS, senderName: 'ACME' })
    expect(html).toContain('Ana García')
    expect(html).toContain('src="https://app.test/mail-icons/gray/linkedin.png"')
    expect(html.indexOf('Cuerpo')).toBeLessThan(html.indexOf('Ana García'))
    expect(html.indexOf('Ana García')).toBeLessThan(html.indexOf('Darme de baja'))
    // La firma va más chica que el cuerpo.
    expect(html).toMatch(/font-size:14px[^"]*">Ana García/)
  })

  it('la campaña lo puede sacar', () => {
    const html = renderCampaignHtml({ blocks: [], brandFooter: footer, showBrandFooter: false, assetBase: ASSETS })
    expect(html).not.toContain('Ana García')
    expect(html).not.toContain('mail-icons')
    const txt = renderCampaignText({ blocks: [], brandFooter: footer, showBrandFooter: false })
    expect(txt).not.toContain('Ana García')
  })

  it('la versión en texto lleva la firma y las redes como URL', () => {
    const txt = renderCampaignText({ blocks: [], brandFooter: footer, senderName: 'ACME' })
    expect(txt).toContain('Ana García')
    expect(txt).toContain('LinkedIn: https://linkedin.com/company/acme')
    expect(txt.indexOf('LinkedIn')).toBeLessThan(txt.indexOf('Darme de baja'))
  })
})
