import { useState, useEffect } from 'react'
import api from '../../api/client'
import ConfirmModal from '../ConfirmModal'
import { fmtBytes } from '../../lib/fileIcons'

const input = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500'
const label = 'block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1'
const secondaryBtn = 'border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-40 font-medium rounded-xl py-2 px-3 text-sm'
const CURRENCIES = ['ARS', 'USD', 'EUR']
const MAX_MB = 30 // espejo de PDF_MAX_MB (backend/src/routes/ventas.routes.js)

const emptyPlan = (name, currency) => ({ label: name, price: '', currency, plusIva: true, services: [] })
const isEmptyPlan = p => (p.price === '' || p.price == null) && p.services.length === 0

// PDF final de una propuesta, armado por fuera. Tres usos con la misma pantalla:
//  - sin `proposal`: propuesta nueva que es directamente un PDF (no pasa por la IA);
//  - `proposal` sin PDF: cargarle la versión final;
//  - `proposal` con PDF: verlo, compartirlo, reemplazarlo o quitarlo.
// Los planes se revisan acá porque BlissTracker no lee el PDF, y al convertir el lead en
// proyecto los servicios salen de la propuesta guardada.
export default function ProposalPdfModal({ leadId, currency = 'ARS', proposal, onClose, onSaved, onOpenOriginal }) {
  const hasPdf = !!proposal?.pdfName
  const hasOriginal = !!(proposal?.doc || proposal?.content)
  const [file, setFile] = useState(null)
  const [title, setTitle] = useState(proposal?.title || '')
  const [plans, setPlans] = useState(() => (proposal ? (proposal.plans || []).map(p => ({ ...p, services: p.services || [] })) : [emptyPlan('Plan único', currency)]))
  const [catalog, setCatalog] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => { api.get('/services').then(({ data }) => setCatalog(data)).catch(() => {}) }, [])

  function pickFile(e) {
    const f = e.target.files?.[0]
    e.target.value = '' // permite volver a elegir el mismo archivo
    if (!f) return
    if (!/\.pdf$/i.test(f.name)) return setError('El archivo tiene que ser un PDF')
    if (f.size > MAX_MB * 1024 * 1024) return setError(`El PDF supera el máximo de ${MAX_MB} MB.`)
    setError('')
    setFile(f)
    if (!title.trim()) setTitle(f.name.replace(/\.pdf$/i, ''))
  }

  const updatePlan = (i, changes) => setPlans(ps => ps.map((p, j) => (j === i ? { ...p, ...changes } : p)))
  function toggleService(i, service) {
    const current = plans[i].services
    const on = current.some(s => s.name === service.name)
    updatePlan(i, { services: on ? current.filter(s => s.name !== service.name) : [...current, { name: service.name, description: service.description || null }] })
  }

  async function submit() {
    if (!hasPdf && !file) return setError('Elegí el PDF de la propuesta')
    setSaving(true); setError('')
    const base = `/ventas/leads/${leadId}/proposals`
    // En una propuesta nueva los planes son opcionales: uno sin precio ni servicios no se guarda.
    const cleanPlans = proposal ? plans : plans.filter(p => !isEmptyPlan(p))
    try {
      if (file) {
        const form = new FormData()
        form.append('title', title.trim())
        form.append('plans', JSON.stringify(cleanPlans))
        form.append('file', file)
        if (proposal) await api.put(`${base}/${proposal.id}/pdf`, form)
        else await api.post(`${base}/pdf`, form)
      } else {
        await api.patch(`${base}/${proposal.id}`, { title, status: 'confirmed', ...(cleanPlans.length ? { plans: cleanPlans } : {}) })
      }
      onSaved?.()
      onClose()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
      setSaving(false)
    }
  }

  async function removePdf() {
    setSaving(true); setError('')
    try {
      await api.delete(`/ventas/leads/${leadId}/proposals/${proposal.id}/pdf`)
      onSaved?.()
      onClose()
    } catch (err) {
      setConfirmRemove(false)
      setError(err.response?.data?.error || 'No se pudo quitar el PDF')
      setSaving(false)
    }
  }

  // La pestaña se abre antes del pedido: si se abre después, el navegador la bloquea.
  async function openPdf({ inline }) {
    const win = inline ? window.open('', '_blank') : null
    try {
      const { data } = await api.get(`/ventas/leads/${leadId}/proposals/${proposal.id}/pdf${inline ? '?inline=1' : ''}`)
      if (win) win.location.href = data.url
      else window.location.assign(data.url)
    } catch (err) {
      win?.close()
      setError(err.response?.data?.error || 'No se pudo abrir el PDF')
    }
  }

  function copyLink() {
    navigator.clipboard.writeText(`${window.location.origin}/proposal/${proposal.publicToken}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4 py-6 overflow-y-auto">
      <div role="dialog" aria-modal="true" aria-label="PDF final de la propuesta" className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-2xl p-6 my-auto space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-gray-900 dark:text-white">
            {!proposal ? 'Cargar propuesta en PDF' : hasPdf ? 'PDF final' : 'Subir PDF final'}
            {proposal && <span className="ml-2 text-xs text-gray-400">v{proposal.version}</span>}
          </h2>
          <button onClick={onClose} aria-label="Cerrar" className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 text-xl leading-none">×</button>
        </div>

        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{error}</p>}

        {hasPdf && (
          <div className="flex flex-wrap gap-2">
            <button onClick={() => openPdf({ inline: true })} className={secondaryBtn}>Ver PDF</button>
            <button onClick={() => openPdf({ inline: false })} className={secondaryBtn}>Descargar</button>
            <button onClick={copyLink} disabled={proposal.status !== 'confirmed'} title={proposal.status !== 'confirmed' ? 'Guardá para confirmar la propuesta y habilitar el link' : 'Copiar el link para el cliente'} className={secondaryBtn}>{copied ? 'Copiado' : 'Link'}</button>
            {hasOriginal && <button onClick={onOpenOriginal} className={secondaryBtn}>Ver versión original</button>}
            {hasOriginal && <button onClick={() => setConfirmRemove(true)} disabled={saving} className="text-sm text-red-500 hover:text-red-700 px-2">Quitar PDF</button>}
          </div>
        )}

        <div>
          <span className={label}>{hasPdf ? 'Reemplazar por otro PDF (opcional)' : 'Archivo'}</span>
          <label className="flex items-center gap-3 border border-dashed border-gray-300 dark:border-gray-600 rounded-xl px-4 py-3 cursor-pointer hover:border-primary-500">
            <span className="flex-1 min-w-0 truncate text-sm text-gray-700 dark:text-gray-200">
              {file ? `${file.name} (${fmtBytes(file.size)})` : hasPdf ? `Actual: ${proposal.pdfName}` : `PDF de hasta ${MAX_MB} MB`}
            </span>
            <span className="shrink-0 text-sm font-medium text-primary-600">{file ? 'Cambiar' : 'Elegir PDF'}</span>
            <input type="file" accept=".pdf,application/pdf" aria-label="PDF de la propuesta" className="sr-only" onChange={pickFile} />
          </label>
          {!hasPdf && (
            <p className="text-[11px] text-gray-400 mt-1">
              La propuesta queda confirmada y el cliente ve este PDF en el link{hasOriginal ? ', que sigue siendo el mismo. La versión original queda guardada para el equipo.' : '.'}
            </p>
          )}
        </div>

        <div>
          <label className={label} htmlFor="proposal-pdf-title">Título</label>
          <input id="proposal-pdf-title" className={`${input} w-full`} value={title} onChange={e => setTitle(e.target.value)} />
        </div>

        <div>
          <span className={label}>Precios y servicios</span>
          <p className="text-[11px] text-gray-400 mb-2">Revisá que coincidan con el PDF: BlissTracker no lo lee, y al convertir el lead en proyecto toma los servicios de acá.</p>
          <div className="space-y-3">
            {plans.map((plan, i) => {
              // Los servicios que no están en el catálogo (escritos a mano o renombrados) también se pueden sacar.
              const extra = plan.services.filter(s => !catalog.some(c => c.name === s.name))
              return (
                <div key={i} className="border border-gray-200 dark:border-gray-700 rounded-xl p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input aria-label="Nombre del plan" className={`${input} flex-1 min-w-[8rem]`} value={plan.label} onChange={e => updatePlan(i, { label: e.target.value })} />
                    <select aria-label="Moneda" className={input} value={plan.currency} onChange={e => updatePlan(i, { currency: e.target.value })}>
                      {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <input aria-label="Precio por mes" type="number" min="0" placeholder="Precio/mes" className={`${input} w-28`} value={plan.price ?? ''} onChange={e => updatePlan(i, { price: e.target.value === '' ? '' : Number(e.target.value) })} />
                    <label className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 select-none">
                      <input type="checkbox" className="accent-primary-600" checked={!!plan.plusIva} onChange={e => updatePlan(i, { plusIva: e.target.checked })} />
                      + IVA
                    </label>
                    {plans.length > 1 && <button type="button" aria-label="Eliminar plan" onClick={() => setPlans(ps => ps.filter((_, j) => j !== i))} className="text-gray-400 hover:text-red-500 text-lg leading-none px-1">×</button>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {[...extra, ...catalog].map(s => {
                      const on = plan.services.some(x => x.name === s.name)
                      return (
                        <button key={s.name} type="button" aria-pressed={on} onClick={() => toggleService(i, s)}
                          className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${on ? 'bg-primary-600 border-primary-600 text-white' : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300'}`}>
                          {s.name}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
            <button type="button" onClick={() => setPlans(ps => [...ps, emptyPlan(`Plan ${ps.length + 1}`, currency)])} className="text-xs font-medium text-primary-600 hover:text-primary-700 border border-dashed border-primary-300 dark:border-primary-700 rounded-full px-3 py-1">+ Agregar plan</button>
          </div>
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className={secondaryBtn}>Cancelar</button>
          <button onClick={submit} disabled={saving} className="flex-1 bg-primary-600 hover:bg-primary-700 disabled:opacity-60 text-white font-semibold rounded-xl py-2.5 text-sm">
            {saving ? 'Guardando…' : !hasPdf ? 'Subir PDF' : file ? 'Reemplazar PDF' : 'Guardar'}
          </button>
        </div>
      </div>

      <ConfirmModal
        open={confirmRemove}
        title="Quitar el PDF final"
        message="El archivo se elimina y el cliente vuelve a ver la versión original en el mismo link."
        confirmLabel="Quitar PDF"
        loading={saving}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={removePdf}
      />
    </div>
  )
}
