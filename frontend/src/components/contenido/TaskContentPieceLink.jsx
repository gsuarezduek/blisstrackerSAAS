import { Link } from 'react-router-dom'
import { CalendarDays } from 'lucide-react'
import { Icon } from '../ui/Icon'
import ContentStatusBadge from './ContentStatusBadge'
import ContentNetworkChips from './ContentNetworkChips'
import { statusMeta } from './contentCatalog'
import { fmtPublishDate, publishToneClass } from '../../utils/format'

const API_URL = import.meta.env.VITE_API_URL || ''

function parseNetworks(value) {
  if (Array.isArray(value)) return value
  try { const v = JSON.parse(value || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}

// Miniatura: el primer asset que sirve (imagen, o el póster de un video). La URL es la
// pública del asset (no adivinable), la misma que usa la pieza — ver
// backend/src/lib/taskContentPiece.js y formatAsset en controllers/content/_shared.js.
export function taskPieceThumbUrl(contentPiece) {
  const a = contentPiece?.assets?.[0]
  if (!a?.publicId) return null
  return `${API_URL}/api/public/content-asset/${a.publicId}${a.kind === 'video' ? '?poster=1' : ''}`
}

/**
 * La pieza de Contenido de la que viene una tarea ("Enviar al dashboard"): miniatura,
 * título, estado, redes y fecha de publicación, todo como un link a la pieza. Es el
 * mismo bloque en el Dashboard (TaskCard, NowCard) y en el perfil de la persona, para
 * que la tarea diga de qué pieza es sin tener que abrir Contenido.
 *
 * `onClick` deja frenar la propagación cuando la fila que lo contiene también es clickeable.
 */
export default function TaskContentPieceLink({ task, size = 'sm', onClick }) {
  const cp = task?.contentPiece
  if (!cp) return null

  const meta = statusMeta(cp.status)
  const networks = parseNetworks(cp.networks)
  const thumb = taskPieceThumbUrl(cp)
  // Ya publicada o archivada, la fecha deja de ser un aviso: no va en rojo.
  const publishInfo = cp.scheduledDate && !meta.isTerminal ? fmtPublishDate(cp.scheduledDate) : null
  const big = size === 'md'
  const box = big ? 'w-12 h-12' : 'w-10 h-10'

  const body = (
    <>
      {thumb ? (
        <img src={thumb} alt="" loading="lazy" decoding="async" className={`${box} shrink-0 rounded-md object-cover bg-gray-100 dark:bg-gray-700`} />
      ) : (
        <span className={`${box} shrink-0 rounded-md flex items-center justify-center bg-sky-50 dark:bg-sky-900/20 text-sky-600 dark:text-sky-300`}>
          <Icon as={CalendarDays} size={big ? 18 : 16} />
        </span>
      )}
      <span className="min-w-0 flex flex-col gap-1">
        <span className={`truncate font-medium text-gray-800 dark:text-gray-100 ${big ? 'text-sm' : 'text-xs'}`}>
          <span className="text-gray-400 dark:text-gray-500 font-normal">Contenido · </span>{cp.title}
        </span>
        <span className="flex items-center gap-2 flex-wrap text-xs">
          <ContentStatusBadge status={cp.status} />
          {networks.length > 0 && <ContentNetworkChips networks={networks} size="w-3.5 h-3.5" />}
          {publishInfo && <span className={publishToneClass(publishInfo)}>{publishInfo.text}</span>}
          {cp.deletedAt && <span className="text-gray-400 dark:text-gray-500">en la papelera</span>}
        </span>
      </span>
    </>
  )

  const cls = 'inline-flex max-w-full items-center gap-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/60 dark:bg-gray-800/60 p-1.5 pr-3 text-left'

  // En la papelera la pieza no se puede abrir: se muestra igual, sin link.
  if (cp.deletedAt) return <div className={`${cls} opacity-70`}>{body}</div>

  return (
    <Link
      to={`/contenido?projectId=${task.project?.id ?? task.projectId}&piece=${cp.id}`}
      onClick={onClick}
      title="Abrir la pieza de contenido"
      className={`${cls} hover:border-primary-300 dark:hover:border-primary-700 hover:bg-primary-50/40 dark:hover:bg-primary-900/10 transition-colors`}
    >
      {body}
    </Link>
  )
}
