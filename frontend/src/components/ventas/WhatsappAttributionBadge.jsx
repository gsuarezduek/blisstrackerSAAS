import { useEffect, useRef, useState } from 'react'
import api from '../../api/client'
import { LEAD_ORIGINS, originLabel } from './salesCatalog'
import AttributionDetail from './AttributionDetail'

// Origen de la conversación (de dónde vino el contacto) en el header del chat:
// un chip que abre el detalle — campaña, anuncio, página — y permite corregirlo
// a mano (PATCH .../attribution). Una corrección manual ya no la recalcula el
// webhook. El cálculo vive en backend/src/lib/whatsappAttribution.js.
export default function WhatsappAttributionBadge({ conversation, onChanged }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const ref = useRef(null)
  const attribution = conversation?.attribution || null

  useEffect(() => {
    if (!open) return
    function onDown(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    function onKey(e) { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function handleChange(origin) {
    setSaving(true)
    setError(null)
    try {
      const { data } = await api.patch(`/whatsapp/conversations/${conversation.id}/attribution`, { origin: origin || null })
      onChanged?.(data.attribution)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  if (!conversation) return null
  const label = attribution ? originLabel(attribution.origin) : 'Sin origen'

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        onClick={() => setOpen(o => !o)}
        title="De dónde vino este contacto"
        className={`text-xs px-2.5 py-1.5 rounded-lg font-medium ${
          attribution
            ? 'bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40'
            : 'bg-gray-50 dark:bg-gray-700/40 text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700'
        }`}
      >
        Origen: {label}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-30 w-80 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg p-3 space-y-3">
          <div>
            <p className="text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1">Origen del contacto</p>
            <p className="text-[11px] text-gray-400 dark:text-gray-500">
              {!attribution && 'Conversación sin atribuir (anterior a la atribución automática o iniciada por el equipo).'}
              {attribution?.manual && 'Corregido a mano.'}
              {attribution && !attribution.manual && attribution.source === 'meta_referral' && 'Detectado automáticamente: entró por un anuncio de Meta.'}
              {attribution && !attribution.manual && attribution.source === 'click' && 'Detectado automáticamente: entró por el link de seguimiento del sitio.'}
              {attribution && !attribution.manual && attribution.source === 'none' && 'El primer mensaje no traía ningún dato de origen.'}
            </p>
          </div>
          <AttributionDetail detail={attribution?.detail} />
          <label className="block">
            <span className="block text-[11px] font-medium text-gray-500 dark:text-gray-400 mb-1">Corregir</span>
            <select
              value={attribution?.origin || ''}
              disabled={saving}
              onChange={e => handleChange(e.target.value)}
              className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1 text-sm"
            >
              <option value="">Sin origen</option>
              {LEAD_ORIGINS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </label>
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          <p className="text-[11px] text-gray-400 dark:text-gray-500">
            Al crear un lead desde esta conversación se copia el origen. El del lead se corrige en su ficha.
          </p>
        </div>
      )}
    </div>
  )
}
