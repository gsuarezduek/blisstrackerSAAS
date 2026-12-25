// Detalle de la atribución del origen (campaña, anuncio, página…) de una
// conversación de WhatsApp o del lead que nació de ella. El shape lo arma
// backend/src/lib/whatsappAttribution.js: `kind` 'meta_referral' (anuncio
// click-to-WhatsApp de Meta) o 'click' (link de seguimiento del sitio); 'form'
// es un lead del formulario web con sus campos ocultos (mismos campos que
// 'click', ver publicLeadIntake.controller.js `formAttribution`).

function fmtDateTime(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })
}

function shortUrl(url) {
  try {
    const u = new URL(url)
    return `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    return url
  }
}

/** Filas [label, valor, url?] a mostrar, en orden de importancia. */
export function attributionRows(detail) {
  if (!detail) return []
  if (detail.kind === 'meta_referral') {
    return [
      ['Vía', detail.sourceType === 'post' ? 'Publicación de Meta' : 'Anuncio de Meta (click-to-WhatsApp)'],
      ['Anuncio', detail.headline],
      ['Texto', detail.body],
      ['ID del anuncio', detail.sourceId],
      ['Link', detail.sourceUrl && shortUrl(detail.sourceUrl), detail.sourceUrl],
      ['ctwa_clid', detail.ctwaClid],
    ].filter(r => r[1])
  }
  const sourceMedium = [detail.utmSource, detail.utmMedium].filter(Boolean).join(' / ')
  const clickIds = [
    detail.gclid && 'gclid', detail.gbraid && 'gbraid', detail.wbraid && 'wbraid', detail.fbclid && 'fbclid',
  ].filter(Boolean).join(', ')
  return [
    ['Campaña', detail.utmCampaign],
    ['Fuente / medio', sourceMedium],
    ['Anuncio / contenido', detail.utmContent],
    ['Término', detail.utmTerm],
    ['Página', detail.landingPage && shortUrl(detail.landingPage), detail.landingPage],
    ['Venía de', detail.referrer && shortUrl(detail.referrer), detail.referrer],
    ['ID de clic', clickIds],
    detail.kind === 'form'
      ? ['Formulario', fmtDateTime(detail.submittedAt)]
      : ['Clic', [detail.code && `ref ${detail.code}`, fmtDateTime(detail.clickedAt)].filter(Boolean).join(' · ')],
  ].filter(r => r[1])
}

export default function AttributionDetail({ detail, className = '' }) {
  const rows = attributionRows(detail)
  if (rows.length === 0) return null
  return (
    <dl className={`grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-xs ${className}`}>
      {rows.map(([label, value, href]) => (
        <div key={label} className="contents">
          <dt className="text-gray-400 dark:text-gray-500 whitespace-nowrap">{label}</dt>
          <dd className="text-gray-700 dark:text-gray-300 break-all">
            {href
              ? <a href={href} target="_blank" rel="noreferrer noopener" className="text-primary-600 hover:underline">{value}</a>
              : value}
          </dd>
        </div>
      ))}
    </dl>
  )
}
