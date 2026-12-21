import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../api/client'
import { TriangleAlert } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { bannerText } from './contentRetentionText'

/**
 * Aviso arriba de /contenido mientras haya una limpieza anual en curso con algo
 * por borrar. Solo para admin/owner (son quienes pueden descargar y borrar); el
 * detalle vive en Preferencias → Global. Ver ContentRetentionCard.
 */
export default function ContentRetentionBanner({ isAdmin }) {
  const [status, setStatus] = useState(null)

  useEffect(() => {
    if (!isAdmin) return
    let cancelled = false
    api.get('/workspaces/current/content-retention')
      .then(({ data }) => { if (!cancelled) setStatus(data) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [isAdmin])

  if (!isAdmin || !status?.active || !(status.totals?.files > 0)) return null
  return (
    <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
      <Icon as={TriangleAlert} size={16} className="mt-0.5 shrink-0" />
      <p>
        {bannerText(status)}{' '}
        <Link to="/preferences?tab=global#limpieza-contenido" className="font-medium underline">Descargar o borrar ahora</Link>
      </p>
    </div>
  )
}
