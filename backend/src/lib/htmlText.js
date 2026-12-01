const cheerio = require('cheerio')

// HTML del WYSIWYG (notas de reunión, informes) → texto plano con saltos de línea entre
// bloques, para pasárselo como contexto a la IA. Acotado a `maxChars`.
function htmlToText(html, maxChars = 8000) {
  if (!html || typeof html !== 'string') return ''
  const withBreaks = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
  const text = cheerio.load(`<body>${withBreaks}</body>`)('body').text()
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxChars)
}

// Texto que puede venir como HTML del editor o como texto plano (típico de un
// agente por MCP) → HTML. Si no trae ninguna etiqueta, se arma en párrafos
// escapados para que se vea igual que lo tipeado en la app. Mismo criterio que
// `toHtml` de projectSituation.controller.js.
function textToHtml(raw) {
  const text = String(raw ?? '').trim()
  if (!text || text === '<p></p>') return ''
  if (/<[a-z][\s\S]*>/i.test(text)) return text
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return text.split(/\n{2,}/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')
}

module.exports = { htmlToText, textToHtml }
