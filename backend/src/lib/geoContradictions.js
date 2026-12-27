// Red de seguridad DESPUÉS de la IA: descarta los hallazgos que dan por ausente algo que
// el rastreo leyó en la página.
//
// El prompt ya le pasa esas señales como hechos y le prohíbe contradecirlas, y aun así la
// auditoría #511 pidió una firma, una fecha visible y enlaces a organismos oficiales que la
// página tenía. Acá se verifica con código, igual que geoFactGuard con los datos duros.
//
// Mira SOLO el título y exige que la palabra de ausencia esté pegada al tema ("Falta de
// canonical", "Autoría no visible"). Es a propósito: "Autor sin biografía" o "Estadísticas
// sin fecha" son hallazgos válidos aunque haya autor y fecha. Ante la duda, el hallazgo
// queda. Puro, sin red ni DB.

const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ')

const LINKERS = '(?:(?:de|del|la|las|el|los|un|una|total|clar[oa]s?|visibles?|explicit[oa]s?|etiqueta|tag|senales|seccion|estructura|schema|marcado|markup)\\s+)*'
const BEFORE  = `\\b(?:ausencia|falta|faltan|sin|no hay|carece|carencia|no se (?:detecta|detectan|confirma|encuentra|encuentran))\\s+${LINKERS}`
const AFTER   = '(?:ausentes?|faltantes?|inexistentes?|no (?:esta |estan |es |son )?(?:visible|vinculad|comunicad|detectad|presente|definid|confirmad))'

function claimsAbsent(title, topic, after = AFTER) {
  return new RegExp(`${BEFORE}(?:${topic})`).test(title)
    || new RegExp(`(?:${topic})[^.;:()]{0,40}\\b${after}`).test(title)
}

const ORG_FIELD_NAMES = {
  email:        /\b(?:e-?mail|correo)\b/,
  sameAs:       /\bsameas\b/,
  logo:         /\blogo\b/,
  telephone:    /\b(?:telephone|telefono)\b/,
  address:      /\b(?:address|direccion)\b/,
  foundingDate: /\bfoundingdate\b/,
}

// "Schema Organization incompleto: falta email y sameAs" → los campos nombrados después
// de la palabra de ausencia. Se desmiente solo si TODOS están en el JSON-LD.
function deniesPresentOrgFields(title, orgFields) {
  if (!orgFields || !/schema|json-ld|organization|localbusiness/.test(title)) return false
  const after = title.match(/\b(?:falta|faltan|sin|ausencia de|incomplet[oa]|carece de)\b(.*)$/)?.[1]
  if (!after) return false
  const named = Object.keys(ORG_FIELD_NAMES).filter(f => ORG_FIELD_NAMES[f].test(after))
  return named.length > 0 && named.every(f => orgFields[f])
}

const AUTHORITY_TOPIC = '(?:citas?|enlaces?|links?|referencias?|fuentes?)\\b[^.;:()]{0,30}(?:autoridad|regulator|regulador|oficial|organismo|gubernamental|\\.gov|\\.gob)'

/** Motivo por el que el hallazgo queda desmentido por lo leído en la página, o null. */
function contradictionReason(item, pageData) {
  const title = norm(item?.title)
  if (!title || !pageData) return null

  if (pageData.canonical && claimsAbsent(title, 'canonical')) {
    return `la página tiene <link rel="canonical"> (${pageData.canonical})`
  }
  // El canonical suele venir en el mismo título ("Canonical correcto, pero sin hreflang").
  if (pageData.hreflang?.length && claimsAbsent(title, 'hreflang')) {
    return `la página declara hreflang (${pageData.hreflang.map(h => h.lang).join(', ')})`
  }
  // "Falta de rel='me' en enlaces a redes" es otra cosa y puede ser cierto.
  if (pageData.socialLinks?.length
    && claimsAbsent(title, "(?:enlaces?|links?|botones) (?:a|de) (?:las |sus )?(?:redes|perfiles)")) {
    return `la página enlaza a ${pageData.socialLinks.length} perfil(es) en redes`
  }
  // Lo leído es de ESTA página: si el título habla de las notas del blog, no lo desmiente.
  const aboutBlog = /\b(?:blog|notas?|articulos?|posts?)\b/.test(title)
  if (pageData.visibleAuthor && !aboutBlog && claimsAbsent(title, 'autor(?:ia|es|a)?\\b|byline')) {
    return `la página tiene una firma visible ("${pageData.visibleAuthor}")`
  }
  if (pageData.dateSources?.html && !aboutBlog
    && claimsAbsent(title, 'fechas? (?:de (?:publicacion|actualizacion|ultima)|visible)|fechas?$|frescura')) {
    return `la página muestra una fecha (${pageData.dateSources.html})`
  }
  // "FAQ sin referencias a reguladores" habla de las respuestas, no de la página entera.
  if (pageData.authorityLinks?.length && !/\bfaq|preguntas|respuestas/.test(title)
    && claimsAbsent(title, AUTHORITY_TOPIC)) {
    return `la página enlaza a ${pageData.authorityLinks.length} fuente(s) oficial(es)`
  }
  if (deniesPresentOrgFields(title, pageData.orgFields)) {
    return 'los campos que da por faltantes están en el JSON-LD'
  }
  const { questions = 0, answered = 0 } = pageData.faqSchema ?? {}
  if (questions > 0 && answered === questions
    && claimsAbsent(title, 'faqpage', '(?:ausente|faltante|incomplet|sin (?:validacion|respuestas?|estructura|acceptedanswer))')) {
    return `la página tiene FAQPage con ${questions} preguntas, todas con respuesta`
  }
  if (pageData.staticReviews && claimsAbsent(title, 'resenas|testimonios',
    '(?:ausentes?|no (?:son )?(?:rastreable|legible|visible)|invisibles?|(?:solo )?en (?:un )?(?:widget|iframe))')) {
    return `la página tiene ${pageData.staticReviews} reseña(s) en texto`
  }
  return null
}

module.exports = { contradictionReason }
