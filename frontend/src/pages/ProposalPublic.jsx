import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import axios from 'axios'
import DOMPurify from 'dompurify'
import { exportProposalPdf } from '../components/ventas/proposalPdf'
import ProposalDocView from '../components/ventas/ProposalDocView'
import LoadingSpinner from '../components/LoadingSpinner'
import '../components/situation-editor.css'
import { FileText } from 'lucide-react'
import { Icon } from '../components/ui/Icon'

const API = import.meta.env.VITE_API_URL || ''

// Vista pública de solo lectura de una propuesta confirmada — link generado
// desde ProposalModal ("🔗 Link"). Sin auth, sin JWT: todo lo que necesita
// (branding, firma resuelta) viaja en la respuesta de /api/public/proposal/:token,
// no se pega a ningún endpoint autenticado.
export default function ProposalPublic() {
  const { token } = useParams()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [pdfSrc, setPdfSrc] = useState(null) // URL firmada del PDF final, si la propuesta tiene uno
  const [pdfError, setPdfError] = useState('')

  useEffect(() => {
    if (!token) return
    setLoading(true)
    window.scrollTo(0, 0)
    axios.get(`${API}/api/public/proposal/${token}`)
      .then(r => setData(r.data))
      .catch(err => setError(err.response?.data?.error || 'No se pudo cargar la propuesta'))
      .finally(() => setLoading(false))
  }, [token])

  const hasPdf = !!data?.pdf
  useEffect(() => {
    if (!hasPdf) return
    axios.get(`${API}/api/public/proposal/${token}/pdf?inline=1`)
      .then(r => setPdfSrc(r.data.url))
      .catch(() => setPdfError('No se pudo cargar el PDF. Probá recargar la página.'))
  }, [hasPdf, token])

  // La URL firmada vence: se pide una nueva en cada clic, así el link funciona aunque la
  // página haya quedado abierta. La pestaña se abre antes del pedido para que no la bloqueen.
  async function openPdf({ inline }) {
    setPdfError('')
    const win = inline ? window.open('', '_blank') : null
    try {
      const { data: signed } = await axios.get(`${API}/api/public/proposal/${token}/pdf${inline ? '?inline=1' : ''}`)
      if (win) win.location.href = signed.url
      else window.location.assign(signed.url)
    } catch {
      win?.close()
      setPdfError('No se pudo abrir el PDF. Probá de nuevo en un momento.')
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <LoadingSpinner size="lg" className="mb-3" />
          <p className="text-sm text-gray-500">Cargando propuesta...</p>
        </div>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <p className="mb-4"><Icon as={FileText} size={32} className="inline-block text-gray-300 dark:text-gray-600" /></p>
          <p className="text-lg font-semibold text-gray-800 mb-2">Propuesta no disponible</p>
          <p className="text-sm text-gray-500">{error || 'No se encontró la propuesta.'}</p>
        </div>
      </div>
    )
  }

  const ws = data.workspace || {}
  const accent = ws.brandColors?.[0]?.hex || '#F7931A'
  const logoUrl = ws.hasLogo ? `${API}/api/public/logo/${ws.slug}` : null
  const date = new Date(data.createdAt || Date.now()).toLocaleDateString('es-AR', { day: '2-digit', month: 'long', year: 'numeric' })
  const sig = data.signature
  const sigHasData = !!(sig && (sig.name || sig.email || sig.phone || sig.note || sig.closing || (sig.showLogo && logoUrl)))

  return (
    <div className="min-h-screen bg-gray-50">
      <div className={`${data.doc || hasPdf ? 'max-w-4xl' : 'max-w-3xl'} mx-auto px-6 py-10`}>
        <div className="flex items-end justify-between gap-4 border-b-[3px] pb-5 mb-7" style={{ borderColor: accent }}>
          {logoUrl
            ? <img src={logoUrl} alt={ws.name} className="max-h-14 max-w-[200px] object-contain" />
            : <div className="text-lg font-bold text-gray-900">{ws.name}</div>}
          <div className="text-right text-xs text-gray-400">
            {data.companyName && <div>Para: {data.companyName}</div>}
            <div>{date}</div>
          </div>
        </div>

        {hasPdf ? (
          <>
            <h1 className="text-2xl font-extrabold text-gray-900 mb-6">{data.title || `Propuesta v${data.version}`}</h1>
            {/* En el celular los navegadores no muestran bien un PDF embebido: ahí van solo los botones. */}
            {pdfSrc && <iframe src={pdfSrc} title={data.pdf.name} className="hidden md:block w-full h-[80vh] rounded-2xl border border-gray-200 bg-white" />}
            {pdfError && <p role="alert" className="text-sm text-red-600 mt-3">{pdfError}</p>}
          </>
        ) : data.doc ? (
          <div className="bg-white border border-gray-100 rounded-2xl p-6 sm:p-10 shadow-sm">
            <ProposalDocView doc={data.doc} plans={data.plans} accent={accent} title={data.title || `Propuesta v${data.version}`} />
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-extrabold text-gray-900 mb-6">{data.title || `Propuesta v${data.version}`}</h1>
            <div
              className="situation-content bg-white border border-gray-100 rounded-2xl p-6 sm:p-8 shadow-sm"
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(data.content || '<p>(Sin contenido)</p>') }}
            />
          </>
        )}

        {sigHasData && (
          <div className="mt-8 pt-6 border-t-2" style={{ borderColor: accent }}>
            <h2 className="text-sm font-bold text-gray-900 mb-2 pl-3" style={{ borderLeft: `4px solid ${accent}` }}>Contacto</h2>
            {sig.note && <p className="text-sm text-gray-600 mb-2">{sig.note}</p>}
            <p className="text-sm text-gray-700 mb-2">{sig.closing || 'Atte,'}</p>
            <div className="flex items-center gap-4">
              {sig.showLogo && logoUrl && <img src={logoUrl} alt="" className="max-h-12 max-w-[140px] object-contain" />}
              <div className="text-sm leading-relaxed">
                {sig.name && <div className="font-bold text-gray-900">{sig.name}</div>}
                {sig.role && <div className="text-xs text-gray-500">{sig.role}</div>}
                {sig.email && <div className="text-gray-600">{sig.email}</div>}
                {sig.phone && <div className="text-gray-600">{sig.phone}</div>}
              </div>
            </div>
          </div>
        )}

        <div className="mt-8 flex justify-center gap-3">
          {hasPdf && (
            <button onClick={() => openPdf({ inline: true })} className="px-4 py-2 text-sm font-medium rounded-xl border border-gray-300 text-gray-700 bg-white">
              Ver PDF
            </button>
          )}
          <button
            onClick={() => hasPdf ? openPdf({ inline: false }) : exportProposalPdf(
              { createdAt: data.createdAt, title: data.title, content: data.content, doc: data.doc, plans: data.plans, version: data.version, signatureId: data.signatureId },
              { companyName: data.companyName, workspace: ws },
            )}
            className="px-4 py-2 text-sm font-medium rounded-xl text-white"
            style={{ backgroundColor: accent }}
          >
            Descargar PDF
          </button>
        </div>

        <p className="mt-10 text-center text-[11px] text-gray-400">{ws.name}{ws.name ? ' · ' : ''}Documento generado el {date}</p>
      </div>
    </div>
  )
}
