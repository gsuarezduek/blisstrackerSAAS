// Receptor de violaciones de la Content-Security-Policy de la app (frontend/vercel.json,
// hoy en modo Report-Only). Solo registra una línea por violación en los logs de
// Railway: sirve para ver qué bloquearía la política antes de pasarla a obligatoria.
// No guarda nada en la base ni devuelve datos.
//
// Llegan dos formatos: el viejo `report-uri` (`application/csp-report`, un objeto
// `{ "csp-report": {...} }`) y la Reporting API (`application/reports+json`, un
// array de `{ type: 'csp-violation', body: {...} }`).

const MAX_PER_REQUEST = 10

function clip(value, max = 200) {
  const s = String(value ?? '')
  return s.length > max ? `${s.slice(0, max)}…` : s
}

// Sin query string: una URL de la app puede llevar tokens (?token=, links mágicos).
function stripQuery(url) {
  const s = String(url ?? '')
  const i = s.search(/[?#]/)
  return i === -1 ? s : s.slice(0, i)
}

function normalize(report) {
  if (!report || typeof report !== 'object') return null
  const directive = report['effective-directive'] || report.effectiveDirective
    || report['violated-directive'] || report.violatedDirective
  if (!directive) return null
  return {
    directive: clip(directive, 60),
    blocked:   clip(stripQuery(report['blocked-uri'] ?? report.blockedURL ?? report.blockedUri)),
    page:      clip(stripQuery(report['document-uri'] ?? report.documentURL ?? report.documentUri)),
    source:    clip(stripQuery(report['source-file'] ?? report.sourceFile)),
    line:      Number(report['line-number'] ?? report.lineNumber) || null,
    disposition: clip(report.disposition || 'report', 10),
  }
}

function extractReports(body) {
  if (Array.isArray(body)) {
    return body
      .filter(r => r && (r.type === 'csp-violation' || r.body))
      .map(r => normalize(r.body))
  }
  if (body && typeof body === 'object' && body['csp-report']) return [normalize(body['csp-report'])]
  return []
}

function handleCspReport(req, res) {
  const reports = extractReports(req.body).filter(Boolean).slice(0, MAX_PER_REQUEST)
  for (const r of reports) {
    console.warn(`[CSP] ${r.disposition} ${r.directive} bloqueó "${r.blocked}" en ${r.page}${r.source ? ` (${r.source}${r.line ? `:${r.line}` : ''})` : ''}`)
  }
  res.status(204).end()
}

module.exports = { handleCspReport, extractReports }
