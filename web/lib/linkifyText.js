// Parte un texto plano en tramos de texto y de URL, para dibujar las URLs como links
// SIN tratar el contenido como HTML (nada de dangerouslySetInnerHTML: el texto de los
// documentos legales lo escribe SuperAdmin y se muestra tal cual).
//
// Por qué existe: Google y YouTube piden que la política de privacidad "linkee" a sus
// políticas (Google API Services User Data Policy, YouTube ToS, permisos de la cuenta),
// y en un documento de texto plano las URLs no eran clickeables.

const URL_RE = /https?:\/\/[^\s<>"'`]+/g
// Puntuación que suele quedar pegada al final de una URL en un texto ("ver https://x.com.")
// y no es parte de ella. El paréntesis de cierre solo se saca si la URL no abrió uno.
const TRAILING = /[.,;:!?'"\]]+$/

function trimUrl(url) {
  let u = url.replace(TRAILING, '')
  while (u.endsWith(')') && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) {
    u = u.slice(0, -1).replace(TRAILING, '')
  }
  return u
}

/**
 * @param {string} text
 * @returns {Array<{ type: 'text' | 'link', value: string }>}
 */
export function splitLinks(text) {
  if (typeof text !== 'string' || !text) return []
  const out = []
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    const url = trimUrl(m[0])
    if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) })
    out.push({ type: 'link', value: url })
    last = m.index + url.length
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) })
  return out
}
