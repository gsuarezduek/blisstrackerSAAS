import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import axios from 'axios'

const API = import.meta.env.VITE_API_URL || ''

// Vista de impresión de una factura — SOLO la abre el render de PDF del
// backend (Chromium headless, con un token de impresión de vida corta). No
// es una página para personas: sin navegación ni controles, formato A4.
//
// Protocolo con el renderer (services/pdfRenderer.service.js): cuando todo
// está cargado setea window.__INVOICE_PRINT_READY__ = true; si algo falla,
// window.__INVOICE_PRINT_READY___ERROR con el motivo.
const READY_FLAG = '__INVOICE_PRINT_READY__'

function waitForImages(timeoutMs = 10000) {
  const imgs = Array.from(document.images)
  const pending = imgs.filter(img => !img.complete).map(img => new Promise(resolve => {
    img.addEventListener('load', resolve, { once: true })
    img.addEventListener('error', resolve, { once: true })
  }))
  return Promise.race([Promise.all(pending), new Promise(resolve => setTimeout(resolve, timeoutMs))])
}

function fmtMoney(cents) {
  return (cents / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function fmtDate(iso) {
  if (!iso) return '—'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

// RG 1415 exige el comprobante en original y duplicado: el PDF lleva una hoja
// por ejemplar, idénticas salvo la leyenda de arriba.
const COPIES = ['ORIGINAL', 'DUPLICADO']

// "00003-00000041" → punto de venta y número, como los pide el encabezado.
function splitNumber(number) {
  const [pos, num] = String(number || '').split('-')
  return num ? { pos, num } : { pos: '', num: pos }
}

const STYLES = `
  @page { size: A4; margin: 12mm; }
  html, body { background: #fff !important; margin: 0; }
  .invoice-print { -webkit-print-color-adjust: exact; print-color-adjust: exact; color: #111827;
    font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; font-size: 10pt; }
  .inv-copy + .inv-copy { break-before: page; page-break-before: always; }

  .inv-copy-label { border: 1.5px solid #111827; border-bottom: none; text-align: center; font-weight: 700;
    font-size: 11pt; letter-spacing: 0.08em; padding: 1.5mm 0; }

  /* Encabezado: dos mitades separadas por una línea vertical; la letra va en su
     recuadro, arriba y al centro, sobre esa línea (formato RG 1415). */
  .inv-header { position: relative; display: grid; grid-template-columns: 1fr 1fr; border: 1.5px solid #111827;
    margin-bottom: 3mm; }
  .inv-header::after { content: ''; position: absolute; left: 50%; top: 20mm; bottom: 0; border-left: 1.5px solid #111827; }
  .inv-letterbox { position: absolute; left: 50%; top: 0; transform: translateX(-50%); width: 18mm; height: 20mm;
    border: 1.5px solid #111827; border-top: none; background: #fff; text-align: center; box-sizing: border-box;
    display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .inv-letterbox .letter { font-size: 26pt; font-weight: 800; line-height: 1; }
  .inv-letterbox .code { font-size: 6.5pt; margin-top: 1mm; white-space: nowrap; }
  .inv-letter-legend { position: absolute; left: 50%; top: 21mm; transform: translateX(-50%); width: 34mm;
    text-align: center; font-size: 6.5pt; font-weight: 700; background: #fff; z-index: 1; }

  .inv-issuer { padding: 4mm 13mm 4mm 4mm; }
  .inv-issuer-logo { height: 14mm; max-width: 60mm; object-fit: contain; object-position: left; margin-bottom: 3mm; display: block; }
  .inv-issuer h1 { font-size: 13pt; margin: 0 0 2mm; }
  .inv-issuer p { margin: 0; font-size: 9pt; line-height: 1.5; }

  .inv-voucher { padding: 4mm 4mm 4mm 13mm; }
  .inv-voucher h2 { font-size: 16pt; margin: 0 0 3mm; letter-spacing: 0.04em; }
  .inv-voucher p { margin: 0; font-size: 9pt; line-height: 1.55; }
  .inv-voucher .number { font-size: 10.5pt; font-weight: 700; margin-bottom: 1mm; }
  .inv-voucher .date { font-size: 10pt; font-weight: 600; margin-bottom: 2mm; }
  .label { font-weight: 600; }

  .inv-box { border: 1px solid #111827; padding: 2.5mm 4mm; margin-bottom: 3mm; font-size: 9pt; }
  .inv-box p { margin: 0 0 1mm; }
  .inv-box .row { display: flex; flex-wrap: wrap; gap: 1mm 8mm; }

  table.inv-lines { width: 100%; border-collapse: collapse; margin-bottom: 3mm; }
  table.inv-lines th { text-align: left; font-size: 8pt; text-transform: uppercase; background: #f3f4f6;
    border: 1px solid #111827; padding: 4px 6px; }
  table.inv-lines td { font-size: 9.5pt; border-bottom: 1px solid #e5e7eb; padding: 5px 6px; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }

  .inv-totals { display: flex; justify-content: flex-end; margin-bottom: 3mm; }
  .inv-totals table { border-collapse: collapse; min-width: 75mm; }
  .inv-totals td { padding: 2px 8px; font-size: 9.5pt; }
  .inv-totals .grand td { font-size: 12pt; font-weight: 700; border-top: 1px solid #111827; padding-top: 5px; }

  .inv-transparency { border: 1px solid #111827; padding: 2mm 4mm; margin-bottom: 3mm; font-size: 8.5pt; }
  .inv-transparency p { margin: 0 0 1mm; }

  .inv-footer { display: flex; justify-content: space-between; align-items: center; border-top: 1.5px solid #111827; padding-top: 3mm; }
  .inv-qr { width: 28mm; height: 28mm; }
  .inv-footer-mid { flex: 1; padding: 0 6mm; font-size: 8.5pt; }
  .inv-cae { text-align: right; }
  /* L9: la fecha de vencimiento del CAE, en cuerpo de 12 pt como mínimo. */
  .inv-cae p { margin: 0 0 1mm; font-size: 12pt; }
  .inv-legends { margin-top: 3mm; font-size: 7.5pt; }
  .inv-legends p { margin: 0 0 1mm; }
`

function InvoiceCopy({ copy, doc, qrDataUrl, workspace, agencyName }) {
  const { pos, num } = splitNumber(doc.number)
  const t = doc.totals || {}
  const foreign = doc.currency?.id && doc.currency.id !== 'PES'
  return (
    <section className="inv-copy">
      <div className="inv-copy-label">{copy}</div>

      <div className="inv-header">
        <div className="inv-letterbox">
          <div className="letter">{doc.voucherClass}</div>
          <div className="code">Código Nº {doc.code}</div>
        </div>
        {doc.letterLegend && <div className="inv-letter-legend">{doc.letterLegend}</div>}

        <div className="inv-issuer">
          {workspace?.hasLogo && workspace?.slug && (
            <img className="inv-issuer-logo" src={`${API}/api/public/logo/${workspace.slug}`} alt={agencyName}
              onError={(e) => { e.currentTarget.style.display = 'none' }} />
          )}
          <h1>{doc.issuer.tradeName || doc.issuer.legalName}</h1>
          {doc.issuer.tradeName && <p><span className="label">Razón social:</span> {doc.issuer.legalName}</p>}
          <p><span className="label">Domicilio comercial:</span> {doc.issuer.address}</p>
          <p><span className="label">Condición frente al IVA:</span> {doc.issuer.conditionLegend}</p>
        </div>

        <div className="inv-voucher">
          <h2>{doc.title}</h2>
          <p className="number">Punto de Venta: {pos} &nbsp; Comp. Nro: {num}</p>
          <p className="date">Fecha de Emisión: {fmtDate(doc.issueDate)}</p>
          <p><span className="label">CUIT:</span> {doc.issuer.taxId}</p>
          <p><span className="label">Ingresos Brutos:</span> {doc.issuer.grossIncome}</p>
          {doc.issuer.activitiesStartDate && (
            <p><span className="label">Fecha de Inicio de Actividades:</span> {fmtDate(doc.issuer.activitiesStartDate)}</p>
          )}
        </div>
      </div>

      {(doc.servicePeriod || doc.paymentDueDate) && (
        <div className="inv-box">
          <div className="row">
            {doc.servicePeriod && <span><span className="label">Período facturado desde:</span> {fmtDate(doc.servicePeriod.from)}</span>}
            {doc.servicePeriod && <span><span className="label">Hasta:</span> {fmtDate(doc.servicePeriod.to)}</span>}
            {doc.paymentDueDate && <span><span className="label">Fecha de Vto. para el pago:</span> {fmtDate(doc.paymentDueDate)}</span>}
          </div>
        </div>
      )}

      <div className="inv-box">
        <div className="row">
          {doc.receiver.document && (
            <span><span className="label">{doc.receiver.document.label || 'Doc.'}:</span> {doc.receiver.document.number}</span>
          )}
          <span><span className="label">Apellido y Nombre / Razón Social:</span> {doc.receiver.name || 'Consumidor Final'}</span>
        </div>
        <div className="row">
          <span><span className="label">Condición frente al IVA:</span> {doc.receiver.conditionLegend}</span>
          {doc.receiver.address && <span><span className="label">Domicilio:</span> {doc.receiver.address}</span>}
        </div>
        <div className="row">
          <span><span className="label">Condición de venta:</span> {doc.saleConditions}</span>
          {doc.remitos?.length > 0 && <span><span className="label">Remitos:</span> {doc.remitos.join(', ')}</span>}
          {foreign && <span><span className="label">Moneda:</span> {doc.currency.id}{doc.currency.exchangeRate ? ` · Tipo de cambio: ${doc.currency.exchangeRate}` : ''}</span>}
        </div>
      </div>

      <table className="inv-lines">
        <thead>
          <tr><th>Descripción</th><th className="num">Cant.</th><th className="num">Precio unit.</th><th className="num">Importe</th></tr>
        </thead>
        <tbody>
          {doc.lines.map((l, i) => (
            <tr key={i}>
              <td style={{ whiteSpace: 'pre-line' }}>{l.description}</td>
              <td className="num">{l.quantity}</td>
              <td className="num">{l.unitPrice}</td>
              <td className="num">{fmtMoney(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="inv-totals">
        <table>
          <tbody>
            {doc.voucherClass === 'A' && (
              <tr><td>Importe Neto Gravado</td><td className="num">{fmtMoney(t.subtotal || 0)}</td></tr>
            )}
            {t.vatRates?.map(r => (
              <tr key={r.id}><td>IVA {r.rate != null ? `${r.rate}%` : ''}</td><td className="num">{fmtMoney(r.amount)}</td></tr>
            ))}
            {t.exempt > 0 && <tr><td>Importe Exento</td><td className="num">{fmtMoney(t.exempt)}</td></tr>}
            {t.untaxed > 0 && <tr><td>Importe No Gravado</td><td className="num">{fmtMoney(t.untaxed)}</td></tr>}
            {t.otherTaxes?.map(o => (
              <tr key={o.id}><td>{o.description}</td><td className="num">{fmtMoney(o.amount)}</td></tr>
            ))}
            <tr className="grand"><td>Importe Total</td><td className="num">$ {fmtMoney(t.total)}</td></tr>
          </tbody>
        </table>
      </div>

      {doc.transparency && (
        <div className="inv-transparency">
          <p className="label">Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)</p>
          <p>IVA Contenido: $ {fmtMoney(doc.transparency.vatContained)}</p>
          <p>Otros Impuestos Nacionales Indirectos: $ {fmtMoney(doc.transparency.otherNationalIndirectTaxes)}</p>
        </div>
      )}

      <div className="inv-footer">
        <img className="inv-qr" src={qrDataUrl} alt="QR ARCA" />
        <div className="inv-footer-mid"><strong>Comprobante Autorizado</strong></div>
        <div className="inv-cae">
          <p><span className="label">C.A.E. N°:</span> {doc.authorization.code}</p>
          <p><span className="label">Fecha Vto.:</span> {fmtDate(doc.authorization.dueDate)}</p>
        </div>
      </div>

      {doc.legends?.length > 0 && (
        <div className="inv-legends">
          {doc.legends.map((l, i) => <p key={i}>{l.text}</p>)}
        </div>
      )}
    </section>
  )
}

export default function FacturaPrint() {
  const { printToken } = useParams()
  const [payload, setPayload] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    document.documentElement.classList.remove('dark')
    document.title = 'Factura'
    axios.get(`${API}/api/public/invoice-print/${printToken}`)
      .then(r => setPayload(r.data))
      .catch(err => {
        const msg = err.response?.data?.error || err.message || 'No se pudo cargar la factura'
        setError(msg)
        window[`${READY_FLAG}_ERROR`] = msg
      })
  }, [printToken])

  useEffect(() => {
    if (!payload) return
    let cancelled = false
    ;(async () => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      await Promise.all([waitForImages(), document.fonts?.ready])
      if (!cancelled) window[READY_FLAG] = true
    })()
    return () => { cancelled = true }
  }, [payload])

  if (error) return <div style={{ padding: 40, fontFamily: 'sans-serif', color: '#b91c1c' }}>{error}</div>
  if (!payload) return null

  const { document: doc, qrDataUrl, workspace } = payload
  const agencyName = workspace?.name || ''

  return (
    <div className="invoice-print">
      <style>{STYLES}</style>
      {COPIES.map(copy => (
        <InvoiceCopy key={copy} copy={copy} doc={doc} qrDataUrl={qrDataUrl} workspace={workspace} agencyName={agencyName} />
      ))}
    </div>
  )
}
