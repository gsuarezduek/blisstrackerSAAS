// URL del sitio a analizar en "GEO de un competidor": la del proyecto (websiteUrl, que
// a veces se carga sin protocolo) y la del competidor (pegada a mano o el `domain` de un
// competidor de Visibilidad IA, que suele venir como "rival.com").

/** "rival.com" | "https://rival.com/x" → "https://rival.com/x" (href), o null si no es una URL web. */
function normalizeSiteUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return null
  try {
    const u = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null
    return u.href
  } catch { return null }
}

const bareHost = url => new URL(url).hostname.toLowerCase().replace(/^www\./, '')

/** El mismo sitio aunque uno lleve www y el otro no. */
function sameSite(a, b) {
  if (!a || !b) return false
  try { return bareHost(a) === bareHost(b) } catch { return false }
}

module.exports = { normalizeSiteUrl, sameSite, bareHost }
