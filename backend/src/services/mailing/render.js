// Render de campañas de Mailing: bloques → HTML de mail (tablas + estilos inline,
// lo único que Outlook y Gmail respetan) + versión en texto plano.
//
// El contenido NUNCA es HTML que escribe la persona: los bloques son datos
// (títulos, URLs, colores) y el texto rico es el JSON de TipTap, que se convierte
// acá con el mismo schema que el editor. Así no hace falta sanitizar HTML
// arbitrario: lo único que sale es lo que este archivo sabe generar.
//
// El HTML que se congela al lanzar lleva placeholders que se resuelven por
// destinatario en `personalize`:
//   {{nombre}} {{apellido}} {{email}} {{campo.x}}   variables del contacto
//   {{nombre|hola}}                                  con valor por defecto
//   {{__click:N}}  {{__open_url}}  {{__unsub_url}}   tracking y baja (sistema)
// TipTap del lado del servidor (happy-dom, ESM) se carga recién al convertir el
// primer texto: requerirlo arriba lo haría cargar en cada require de la app
// (y Jest no puede parsear happy-dom, lo que rompería todos los tests que
// levantan app.js).
let tiptap = null
function loadTiptap() {
  if (tiptap) return tiptap
  const { generateHTML } = require('@tiptap/html/server')
  const StarterKit = require('@tiptap/starter-kit').default
  const { Color, TextStyle } = require('@tiptap/extension-text-style')
  // Mismo set que frontend/src/components/marketing/mailing/MailTextEditor.jsx.
  // StarterKit v3 ya trae Link y Underline.
  const extensions = [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      codeBlock: false,
      code: false,
      blockquote: false,
      horizontalRule: false,
      link: { openOnClick: false, autolink: true },
    }),
    TextStyle,
    Color,
  ]
  tiptap = { generateHTML, extensions }
  return tiptap
}

const BLOCK_TYPES = ['heading', 'text', 'image', 'button', 'divider', 'spacer', 'social']
const MAX_BLOCKS = 60
const DEFAULT_BRAND = '#E67A1F'
const FONT = "Helvetica, Arial, sans-serif"

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescHtml(s) {
  return String(s ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/
function safeColor(c, fallback) {
  return typeof c === 'string' && HEX_RE.test(c) ? c : fallback
}

// Solo http(s) y mailto. Un `javascript:` o un `data:` en un mail no tiene
// ningún uso legítimo, y los placeholders de variables sí se permiten adentro
// (ej. https://x.com/?ref={{email}}).
function safeUrl(u, { allowMailto = true } = {}) {
  if (typeof u !== 'string') return null
  const v = u.trim()
  if (!v) return null
  if (/^https?:\/\//i.test(v)) return v.slice(0, 2000)
  if (allowMailto && /^mailto:/i.test(v)) return v.slice(0, 500)
  return null
}

// ── Redes sociales ─────────────────────────────────────────────────────────────
// Los íconos son PNG fijos servidos por la app (frontend/public/mail-icons/<estilo>/<red>.png):
// un mail enviado los pide meses después, así que la URL tiene que ser pública y
// permanente, y PNG porque Gmail y Outlook no muestran SVG. Los genera una sola
// vez un script (círculo + glifo blanco, 96 px para mostrarse a 32).
const SOCIAL_NETWORKS = {
  instagram: { label: 'Instagram', profile: h => `https://www.instagram.com/${h}` },
  facebook:  { label: 'Facebook',  profile: h => `https://www.facebook.com/${h}` },
  linkedin:  { label: 'LinkedIn' },
  tiktok:    { label: 'TikTok',    profile: h => `https://www.tiktok.com/@${h}` },
  youtube:   { label: 'YouTube',   profile: h => `https://www.youtube.com/@${h}` },
  x:         { label: 'X',         profile: h => `https://x.com/${h}` },
  threads:   { label: 'Threads',   profile: h => `https://www.threads.net/@${h}` },
  whatsapp:  { label: 'WhatsApp' },
  pinterest: { label: 'Pinterest', profile: h => `https://www.pinterest.com/${h}` },
  website:   { label: 'Sitio web' },
  email:     { label: 'Email' },
}
const ICON_STYLES = ['color', 'dark', 'gray']
const MAX_SOCIAL_LINKS = 12
const ICON_PX = 32

/**
 * Lo que la persona pega → URL del perfil. Acepta la URL completa y, para que
 * cargarlo sea rápido, también el usuario (`@marca`), un dominio sin https
 * (`marca.com`), un email o un número de WhatsApp. Lo que no se entiende → null.
 */
function normalizeSocialUrl(network, raw) {
  const v = typeof raw === 'string' ? raw.trim() : ''
  if (!v || !SOCIAL_NETWORKS[network]) return null
  if (network === 'email') {
    const email = v.replace(/^mailto:/i, '')
    return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? `mailto:${email}`.slice(0, 500) : null
  }
  if (/^https?:\/\//i.test(v)) return safeUrl(v, { allowMailto: false })
  if (network === 'whatsapp') {
    const digits = v.replace(/[^\d]/g, '')
    return digits.length >= 8 && digits.length <= 15 ? `https://wa.me/${digits}` : null
  }
  const handle = v.replace(/^@/, '')
  const profile = SOCIAL_NETWORKS[network].profile
  if (profile && /^[\w.-]{1,60}$/.test(handle) && !/\.(com|net|org|ar|io|app)(\/|$)/i.test(handle)) return profile(handle)
  // Un dominio sin protocolo (cliente.com, instagram.com/marca).
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return safeUrl(`https://${v}`, { allowMailto: false })
  return null
}

function sanitizeSocialLinks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const l of raw) {
    if (out.length >= MAX_SOCIAL_LINKS) break
    if (!l || typeof l !== 'object' || !SOCIAL_NETWORKS[l.network]) continue
    const url = normalizeSocialUrl(l.network, l.url)
    if (url) out.push({ network: l.network, url })
  }
  return out
}

function pickIconStyle(s) {
  return ICON_STYLES.includes(s) ? s : 'color'
}

/**
 * Pie de marca del proyecto (MailingConfig.brandFooter): firma en texto rico +
 * fila de íconos. Vacío → null, así "no hay pie" es una sola condición.
 */
function sanitizeBrandFooter(raw) {
  if (!raw || typeof raw !== 'object') return null
  const signature = raw.signature && typeof raw.signature === 'object' && raw.signature.type === 'doc' ? raw.signature
    : typeof raw.signature === 'string' && raw.signature.trim() ? plainTextDoc(raw.signature) : null
  const hasSignature = !!textDocToPlain(signature).trim()
  const links = sanitizeSocialLinks(raw.links)
  if (!hasSignature && !links.length) return null
  return {
    signature: hasSignature ? signature : null,
    links,
    iconStyle: pickIconStyle(raw.iconStyle),
    align: raw.align === 'center' ? 'center' : 'left',
  }
}

// Base de los íconos: el host de la app, el mismo que sirve las páginas de baja.
// Require perezoso: config.js trae prisma, y render.js se usa en tests puros.
function defaultAssetBase() {
  return require('./config').frontendBase()
}

function renderSocialRow(links, { style, align, assetBase }) {
  if (!links?.length) return ''
  const base = String(assetBase || defaultAssetBase()).replace(/\/$/, '')
  const cells = links.map((l, i) => {
    const label = SOCIAL_NETWORKS[l.network].label
    const img = `<img src="${escHtml(`${base}/mail-icons/${style}/${l.network}.png`)}" width="${ICON_PX}" height="${ICON_PX}" alt="${escHtml(label)}" style="display:block;width:${ICON_PX}px;height:${ICON_PX}px;border:0">`
    // Separación solo a la derecha: alineada a la izquierda, la fila arranca al ras del texto.
    return `<td style="padding:0 ${i < links.length - 1 ? 8 : 0}px 0 0"><a href="${escHtml(l.url)}" style="text-decoration:none">${img}</a></td>`
  }).join('')
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:0 ${align === 'center' ? 'auto' : align === 'right' ? '0 0 auto' : '0'}"><tr>${cells}</tr></table>`
}

function socialLinksText(links) {
  return links.map(l => `${SOCIAL_NETWORKS[l.network].label}: ${l.url.replace(/^mailto:/i, '')}`).join('\n')
}

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function pickAlign(a) {
  return ['left', 'center', 'right'].includes(a) ? a : 'left'
}

/**
 * Texto plano → documento de TipTap: un párrafo por bloque separado por línea en
 * blanco, y los saltos simples como salto de línea. Es el formato que usan los
 * agentes por MCP (`{ type: 'text', text: '...' }`), que no tienen el editor.
 */
function plainTextDoc(text) {
  const paragraphs = String(text).slice(0, 20000).split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
  return {
    type: 'doc',
    content: paragraphs.map(p => ({
      type: 'paragraph',
      content: p.split('\n').flatMap((line, i) => [
        ...(i ? [{ type: 'hardBreak' }] : []),
        ...(line ? [{ type: 'text', text: line }] : []),
      ]),
    })),
  }
}

/**
 * Normaliza lo que manda el editor: descarta tipos desconocidos, recorta strings,
 * valida URLs y colores. Lo que no pasa queda afuera en silencio — el editor
 * nunca manda eso, así que solo puede venir de un request armado a mano.
 */
function sanitizeBlocks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const b of raw.slice(0, MAX_BLOCKS)) {
    if (!b || typeof b !== 'object' || !BLOCK_TYPES.includes(b.type)) continue
    const id = str(b.id, 40) || Math.random().toString(36).slice(2, 10)
    switch (b.type) {
      case 'heading':
        out.push({ id, type: 'heading', text: str(b.text, 300), align: pickAlign(b.align), size: b.size === 'sm' ? 'sm' : 'lg' })
        break
      case 'text':
        out.push({
          id, type: 'text',
          doc: b.doc && typeof b.doc === 'object' && b.doc.type === 'doc' ? b.doc
            : typeof b.text === 'string' ? plainTextDoc(b.text) : { type: 'doc', content: [] },
        })
        break
      case 'image':
        out.push({
          id, type: 'image',
          url:   safeUrl(b.url, { allowMailto: false }) || '',
          alt:   str(b.alt, 200),
          href:  safeUrl(b.href) || '',
          width: Math.min(100, Math.max(20, Number(b.width) || 100)),
          align: pickAlign(b.align || 'center'),
        })
        break
      case 'button':
        out.push({
          id, type: 'button',
          label: str(b.label, 80) || 'Ver más',
          href:  safeUrl(b.href) || '',
          color: safeColor(b.color, null),
          align: pickAlign(b.align || 'center'),
        })
        break
      case 'divider':
        out.push({ id, type: 'divider' })
        break
      case 'spacer':
        out.push({ id, type: 'spacer', height: Math.min(80, Math.max(8, Number(b.height) || 24)) })
        break
      case 'social':
        // Los links se guardan con URL ya normalizada; un link que no se entiende
        // se descarta, pero el bloque queda (vacío no se dibuja).
        out.push({ id, type: 'social', links: sanitizeSocialLinks(b.links), style: pickIconStyle(b.style), align: pickAlign(b.align || 'center') })
        break
    }
  }
  return out
}

// TipTap genera HTML semántico sin estilos; los clientes de mail ignoran casi
// todo CSS que no sea inline, así que se los agregamos acá.
function styleTextHtml(html, brand, { size = 16 } = {}) {
  const out = html
    // El serializer del lado del servidor (happy-dom) agrega xmlns al primer nivel.
    .replace(/ xmlns="[^"]*"/g, '')
    .replace(/<p>/g, `<p style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.55;color:#1f2937">`)
    .replace(/<p style="text-align: ?(\w+);?">/g, (_, a) => `<p style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.55;color:#1f2937;text-align:${pickAlign(a)}">`)
    .replace(/<h2>/g, `<h2 style="margin:0 0 12px;font-family:${FONT};font-size:22px;line-height:1.3;color:#111827">`)
    .replace(/<h3>/g, `<h3 style="margin:0 0 10px;font-family:${FONT};font-size:18px;line-height:1.3;color:#111827">`)
    .replace(/<ul>/g, `<ul style="margin:0 0 14px;padding-left:22px;font-family:${FONT};font-size:16px;line-height:1.55;color:#1f2937">`)
    .replace(/<ol>/g, `<ol style="margin:0 0 14px;padding-left:22px;font-family:${FONT};font-size:16px;line-height:1.55;color:#1f2937">`)
    .replace(/<li><p style="[^"]*">/g, '<li><p style="margin:0 0 4px">')
    // Links: color de marca + sacamos target/rel (en un mail no aplican) y
    // cualquier href que no sea http(s)/mailto se neutraliza.
    .replace(/<a ([^>]*?)href="([^"]*)"([^>]*)>/g, (_, pre, href, post) => {
      const ok = safeUrl(unescHtml(href))
      return `<a href="${ok ? escHtml(ok) : '#'}" style="color:${brand};text-decoration:underline">`
    })
  // La firma va más chica, en gris y con las líneas juntas, como el texto de un pie.
  return size === 16 ? out : out
    .replace(/margin:0 0 14px;font-family/g, 'margin:0 0 2px;font-family')
    .replace(/font-size:16px;line-height:1.55;color:#1f2937/g, `font-size:${size}px;line-height:1.5;color:#4b5563`)
}

function textDocToHtml(doc, brand, opts) {
  if (!doc?.content?.length) return ''
  try {
    const { generateHTML, extensions } = loadTiptap()
    return styleTextHtml(generateHTML(doc, extensions), brand, opts)
  } catch {
    return ''
  }
}

function textDocToPlain(node) {
  if (!node) return ''
  if (node.type === 'text') return node.text || ''
  const inner = (node.content || []).map(textDocToPlain).join('')
  if (node.type === 'paragraph' || node.type === 'heading') return inner + '\n\n'
  if (node.type === 'listItem') return '- ' + inner.trim() + '\n'
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'bulletList' || node.type === 'orderedList') return inner + '\n'
  return inner
}

function row(inner, padding = '0 32px') {
  return `<tr><td style="padding:${padding}">${inner}</td></tr>`
}

function renderBlock(b, brand, assetBase) {
  switch (b.type) {
    case 'heading': {
      const size = b.size === 'sm' ? 20 : 26
      return row(`<h1 style="margin:0 0 14px;font-family:${FONT};font-size:${size}px;line-height:1.25;color:#111827;text-align:${b.align}">${escHtml(b.text)}</h1>`)
    }
    case 'text':
      return row(textDocToHtml(b.doc, brand))
    case 'image': {
      if (!b.url) return ''
      const w = Math.round(536 * (b.width / 100))
      let img = `<img src="${escHtml(b.url)}" alt="${escHtml(b.alt)}" width="${w}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;${b.align === 'center' ? 'margin:0 auto;' : b.align === 'right' ? 'margin-left:auto;' : ''}">`
      if (b.href) img = `<a href="${escHtml(b.href)}" style="text-decoration:none">${img}</a>`
      return row(`<div style="margin:0 0 16px;text-align:${b.align}">${img}</div>`)
    }
    case 'button': {
      if (!b.href) return ''
      const color = b.color || brand
      return row(
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${b.align}" style="margin:4px ${b.align === 'center' ? 'auto' : '0'} 18px">` +
        `<tr><td style="border-radius:6px;background:${color}">` +
        `<a href="${escHtml(b.href)}" style="display:inline-block;padding:12px 26px;font-family:${FONT};font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px">${escHtml(b.label)}</a>` +
        `</td></tr></table>`,
      )
    }
    case 'divider':
      return row('<div style="border-top:1px solid #e5e7eb;margin:8px 0 22px;font-size:0;line-height:0">&nbsp;</div>')
    case 'spacer':
      return row(`<div style="height:${b.height}px;font-size:0;line-height:0">&nbsp;</div>`)
    case 'social':
      if (!b.links.length) return ''
      return row(`<div style="margin:0 0 18px">${renderSocialRow(b.links, { style: b.style, align: b.align, assetBase })}</div>`)
    default:
      return ''
  }
}

/** Firma + redes del proyecto, dentro de la tarjeta blanca, separada del cuerpo. */
function renderBrandFooter(footer, brand, assetBase) {
  if (!footer) return ''
  const parts = []
  if (footer.signature) parts.push(`<div style="text-align:${footer.align}">${textDocToHtml(footer.signature, brand, { size: 14 })}</div>`)
  if (footer.links.length) parts.push(`<div style="margin:${footer.signature ? '14px' : '0'} 0 6px">${renderSocialRow(footer.links, { style: footer.iconStyle, align: footer.align, assetBase })}</div>`)
  return row('<div style="border-top:1px solid #e5e7eb;margin:8px 0 20px;font-size:0;line-height:0">&nbsp;</div>') + row(parts.join(''))
}

/**
 * Arma el mail completo a partir de los bloques. Los links quedan tal cual (el
 * tracking se aplica después, en `prepareTracking`) y el pie con dirección + baja
 * se agrega siempre: no hay forma de sacarlo desde el editor. El pie de marca
 * (firma + redes del proyecto) va si está configurado y la campaña no lo apagó.
 */
function renderCampaignHtml({ subject, preheader, blocks, brandColor, senderName, postalAddress, brandFooter, showBrandFooter = true, assetBase }) {
  const brand = safeColor(brandColor, DEFAULT_BRAND)
  const body = sanitizeBlocks(blocks).map(b => renderBlock(b, brand, assetBase)).join('') +
    (showBrandFooter ? renderBrandFooter(sanitizeBrandFooter(brandFooter), brand, assetBase) : '')
  const pre = preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escHtml(preheader)}${'&nbsp;&zwnj;'.repeat(40)}</div>`
    : ''
  const footer =
    `<p style="margin:0 0 6px;font-family:${FONT};font-size:12px;line-height:1.5;color:#6b7280">` +
    `${escHtml(senderName || '')}${postalAddress ? ' · ' + escHtml(postalAddress) : ''}</p>` +
    `<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.5;color:#6b7280">` +
    `Recibís este mail porque estás suscripto/a a nuestras novedades. ` +
    `<a href="{{__unsub_url}}" style="color:#6b7280;text-decoration:underline">Darme de baja</a></p>`

  return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${escHtml(subject || '')}</title></head>` +
    '<body style="margin:0;padding:0;background:#f3f4f6">' + pre +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6">' +
    '<tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:10px">' +
    '<tr><td style="height:28px;font-size:0;line-height:0">&nbsp;</td></tr>' +
    body +
    '<tr><td style="height:14px;font-size:0;line-height:0">&nbsp;</td></tr>' +
    '</table>' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">' +
    `<tr><td style="padding:18px 32px;text-align:center">${footer}</td></tr>` +
    '</table>' +
    '<img src="{{__open_url}}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">' +
    '</td></tr></table></body></html>'
}

function renderCampaignText({ blocks, senderName, postalAddress, brandFooter, showBrandFooter = true }) {
  const parts = []
  for (const b of sanitizeBlocks(blocks)) {
    if (b.type === 'heading' && b.text) parts.push(b.text + '\n\n')
    else if (b.type === 'text') parts.push(textDocToPlain(b.doc))
    else if (b.type === 'button' && b.href) parts.push(`${b.label}: ${b.href}\n\n`)
    else if (b.type === 'image' && b.alt) parts.push(`[${b.alt}]\n\n`)
    else if (b.type === 'divider') parts.push('---\n\n')
    else if (b.type === 'social' && b.links.length) parts.push(socialLinksText(b.links) + '\n\n')
  }
  const footer = showBrandFooter ? sanitizeBrandFooter(brandFooter) : null
  if (footer) {
    parts.push('---\n\n')
    if (footer.signature) parts.push(textDocToPlain(footer.signature))
    if (footer.links.length) parts.push(socialLinksText(footer.links) + '\n\n')
  }
  parts.push(`--\n${senderName || ''}${postalAddress ? ' · ' + postalAddress : ''}\nDarme de baja: {{__unsub_url}}\n`)
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/**
 * Numera los links http(s) del HTML y los reemplaza por `{{__click:N}}`. Devuelve
 * la lista de URLs (el índice es la posición) para guardarla en MailingLink: el
 * redirect público toma la URL de ahí, nunca del request.
 *
 * No se trackean los mailto ni los links con variables adentro — una URL por
 * destinatario no se puede guardar como una sola fila, y redirigir a una URL
 * armada con datos del request sería justamente un open redirect.
 */
function prepareTracking(html) {
  const links = []
  const index = new Map()
  const out = html.replace(/href="([^"]*)"/g, (m, raw) => {
    const url = unescHtml(raw)
    if (!/^https?:\/\//i.test(url) || url.includes('{{')) return m
    if (!index.has(url)) { index.set(url, links.length); links.push(url) }
    return `href="{{__click:${index.get(url)}}}"`
  })
  return { html: out, links }
}

const VAR_RE = /\{\{\s*([\w.:]+)(?:\|([^}]*))?\s*\}\}/g

/**
 * Resuelve los placeholders para un destinatario. En modo HTML los valores del
 * contacto se escapan (vienen de un CSV o de un formulario público); el valor por
 * defecto ya está escapado porque salió del HTML generado.
 */
function personalize(template, { contact = {}, system = {} }, { html = true } = {}) {
  if (!template) return ''
  return template.replace(VAR_RE, (_, key, def) => {
    if (key.startsWith('__')) {
      if (key.startsWith('__click:')) {
        const fn = system.click
        return fn ? fn(Number(key.slice(8))) : '#'
      }
      const v = system[key.slice(2)]
      return v != null ? (html ? escHtml(v) : String(v)) : ''
    }
    let value
    if (key === 'nombre') value = contact.firstName
    else if (key === 'apellido') value = contact.lastName
    else if (key === 'email') value = contact.email
    else if (key.startsWith('campo.')) value = contact.fields?.[key.slice(6)]
    if (value == null || String(value).trim() === '') {
      const d = (def ?? '').trim()
      return html ? d : unescHtml(d)
    }
    return html ? escHtml(value) : String(value)
  })
}

module.exports = {
  BLOCK_TYPES,
  SOCIAL_NETWORKS,
  ICON_STYLES,
  normalizeSocialUrl,
  sanitizeSocialLinks,
  sanitizeBrandFooter,
  plainTextDoc,
  sanitizeBlocks,
  renderCampaignHtml,
  renderCampaignText,
  prepareTracking,
  personalize,
  escHtml,
  safeUrl,
}
