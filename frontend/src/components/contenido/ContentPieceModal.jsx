import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import api from '../../api/client'
import RichTextEditor from '../RichTextEditor'
import { findDriveEmbeds, driveEmbedUrl } from '../../utils/driveEmbed'
import ConfirmModal from '../ConfirmModal'
import ContentStatusBadge from './ContentStatusBadge'
import ContentNetworkChips from './ContentNetworkChips'
import ContentStarButton from './ContentStarButton'
import ContentOwnerSelect from './ContentOwnerSelect'
import ContentHistoryList from './ContentHistoryList'
import ContentAssetGallery from './ContentAssetGallery'
import ContentAssetUploader from './ContentAssetUploader'
import { fmtRetentionDate } from '../contentRetention/contentRetentionText'
import ContentTaskHistory from './ContentTaskHistory'
import { dashboardSendState, TASK_STATUS_TEXT } from './dashboardSendState'
import ContentCommentThread from './ContentCommentThread'
import ContentFileBrowserModal from './ContentFileBrowserModal'
import { useContentHistory, useContentComments } from './useContentPieces'
import useContentSocket from './useContentSocket'
import { CONTENT_STATUSES, CONTENT_TYPES, CONTENT_NETWORKS } from './contentCatalog'
import { toLocalInput } from './dateHelpers'
import useDebouncedCommit from '../../hooks/useDebouncedCommit'
import { fmtBytes, iconFor } from '../../lib/fileIcons'
import { Check, Link2, Trash2, X } from 'lucide-react'
import { Icon } from '../ui/Icon'

const LABEL = 'text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 block'
const INPUT = 'w-full px-2.5 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 disabled:opacity-60 disabled:cursor-not-allowed'
const TABS  = [
  { id: 'detalles',    label: 'Detalles' },
  { id: 'comentarios', label: 'Comentarios' },
  { id: 'historial',   label: 'Historial' },
]

/**
 * Detalle de una pieza. Recibe el objeto `piece` ya cargado (viene de la lista
 * en memoria, no se refetchea) — las mutaciones de campos pasan por `onUpdate`,
 * que ya trae optimismo + reconciliación con la respuesta del servidor.
 *
 * Los assets (imagen/video) van por sus propios endpoints (`/assets/*`, fuera
 * del PATCH general de la pieza) — por eso cualquier cambio ahí llama a
 * `onPieceChanged` (recarga la lista completa del hook) en vez de hacer
 * optimismo local: es la única forma de que la pieza en memoria refleje el
 * asset nuevo/borrado/reordenado sin duplicar la lógica de fetch acá.
 *
 * El tab "Comentarios" muestra el hilo MEZCLADO (internal + client, ver
 * `visibility="all"` en ContentCommentThread más abajo): el cliente puede
 * comentar desde el portal (aprobar/pedir cambios, o un mensaje suelto), así
 * que el equipo necesita verlo acá, no solo como blurb en "Historial". Lo que
 * el equipo escribe es una nota interna por default; si el proyecto tiene a
 * quién responderle (`clientRecipients`), el cuadro ofrece "Responder al
 * cliente": ese mensaje lo ve el cliente en el portal y le llega por email.
 *
 * `initialTab` deja abrir el modal directo en una pestaña (la campana abre
 * "Comentarios" cuando el cliente escribió).
 */
/**
 * Estado del autoguardado de los campos de texto: "Guardando…", "Guardado" o
 * "No se guardó · Reintentar" (reintenta todos los que fallaron).
 */
export function SaveIndicator({ saves }) {
  const failed = saves.filter(s => s.state === 'error')
  if (failed.length) {
    return (
      <span role="alert" className="text-xs text-red-600 dark:text-red-400">
        No se guardó ·{' '}
        <button type="button" onClick={() => failed.forEach(s => s.retry())} className="font-medium underline hover:no-underline">
          Reintentar
        </button>
      </span>
    )
  }
  if (saves.some(s => s.state === 'saving')) return <span className="text-xs text-gray-400 dark:text-gray-500">Guardando…</span>
  if (saves.some(s => s.state === 'saved')) return <span className="text-xs text-gray-400 dark:text-gray-500">Guardado</span>
  return null
}

export default function ContentPieceModal({ piece, members = [], clientContacts = [], canEdit, currentUserId, isAdmin, initialTab, onUpdate, onStar, onDelete, onPieceChanged, onClose }) {
  const [tab, setTab] = useState(() => (TABS.some(t => t.id === initialTab) ? initialTab : 'detalles'))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [activeAssetId, setActiveAssetId] = useState(null)

  const { events, loading: historyLoading, error: historyError } = useContentHistory(piece.projectId, piece.id)
  const { comments, clientRecipients, addComment, removeComment, refreshComments, applyRemoteDelete } = useContentComments(piece.projectId, piece.id)

  // El socket viaja por proyecto (no hay room por pieza) — acá se filtra por
  // pieceId antes de tocar el estado del hilo, para no mezclar comentarios de
  // otra pieza del mismo proyecto mientras este modal está abierto. El evento
  // trae solo el id del comentario: el hilo se vuelve a pedir.
  useContentSocket(piece.projectId, {
    onCommentNew:     (pieceId) => { if (pieceId === piece.id) refreshComments() },
    onCommentDeleted: (pieceId, id)      => { if (pieceId === piece.id) applyRemoteDelete(id) },
  })

  useEffect(() => {
    if (piece.assets.length && !piece.assets.some(a => a.id === activeAssetId)) {
      setActiveAssetId(piece.assets[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piece.assets])

  const activeAsset = piece.assets.find(a => a.id === activeAssetId) ?? null
  const activeAssetDrive = useMemo(() => (
    activeAsset?.kind === 'link' ? (findDriveEmbeds(activeAsset.url)[0] || null) : null
  ), [activeAsset])

  const handleAssetUploaded = useCallback(() => { onPieceChanged() }, [onPieceChanged])

  const handleReorderAsset = useCallback(async (assetId, order) => {
    await api.patch(`/contenido/projects/${piece.projectId}/pieces/${piece.id}/assets/${assetId}`, { order })
    onPieceChanged()
  }, [piece.projectId, piece.id, onPieceChanged])

  const handleDeleteAsset = useCallback(async (assetId) => {
    await api.delete(`/contenido/projects/${piece.projectId}/pieces/${piece.id}/assets/${assetId}`)
    onPieceChanged()
  }, [piece.projectId, piece.id, onPieceChanged])

  // Archivos del proyecto vinculados (ContentPieceFile) — separados de los
  // assets subidos: comparten storage con Archivos, no tienen URL pública
  // garantizada (solo las imágenes), así que se muestran en su propia lista
  // en vez de mezclarse en ContentAssetGallery/el visor grande.
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false)
  const [filesError, setFilesError] = useState(null)
  const linkedFileIds = useMemo(() => new Set(piece.files.map(f => f.file.id)), [piece.files])

  const handleLinkFile = useCallback(async (file) => {
    await api.post(`/contenido/projects/${piece.projectId}/pieces/${piece.id}/files`, { fileId: file.id })
    onPieceChanged()
  }, [piece.projectId, piece.id, onPieceChanged])

  const handleUnlinkFile = useCallback(async (fileId) => {
    setFilesError(null)
    try {
      await api.delete(`/contenido/projects/${piece.projectId}/pieces/${piece.id}/files/${fileId}`)
      onPieceChanged()
    } catch (err) {
      setFilesError(err.response?.data?.error || 'No se pudo desvincular el archivo')
    }
  }, [piece.projectId, piece.id, onPieceChanged])

  async function handleOpenLinkedFile(file) {
    if (file.mimeType?.startsWith('image/') && file.url) {
      window.open(file.url, '_blank', 'noopener')
      return
    }
    try {
      const res = await api.get(`/projects/${piece.projectId}/files/${file.id}/download`, { responseType: 'blob' })
      const blobUrl = URL.createObjectURL(res.data)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(blobUrl)
    } catch {
      setFilesError('No se pudo abrir el archivo')
    }
  }

  const sendState = dashboardSendState(piece)
  const [sendingToDashboard, setSendingToDashboard] = useState(false)
  const [dashboardError, setDashboardError] = useState(null)
  async function handleSendToDashboard() {
    setSendingToDashboard(true)
    setDashboardError(null)
    try {
      await api.post(`/contenido/projects/${piece.projectId}/pieces/${piece.id}/send-to-dashboard`)
      onPieceChanged()
    } catch (err) {
      setDashboardError(err.response?.data?.error || 'No se pudo enviar al dashboard')
    } finally {
      setSendingToDashboard(false)
    }
  }

  // Los campos de texto se guardan solos (useDebouncedCommit): lo pendiente se manda
  // también al cerrar, y si un guardado falla el texto queda en el campo para
  // reintentar (auditoría 6.5). `onUpdate` devuelve la promesa del PATCH.
  const [title, setTitle, titleSave] = useDebouncedCommit(piece.title, t => {
    const clean = t.trim()
    if (clean && clean !== piece.title) return onUpdate(piece.id, { title: clean })
  })
  const [designDetails, setDesignDetails, designSave] = useDebouncedCommit(piece.designDetails ?? '', v => onUpdate(piece.id, { designDetails: v || null }))
  const [copy, setCopy, copySave] = useDebouncedCommit(piece.copy ?? '', v => onUpdate(piece.id, { copy: v || null }))
  const [hashtags, setHashtags, hashtagsSave] = useDebouncedCommit(piece.hashtags ?? '', v => onUpdate(piece.id, { hashtags: v || null }))
  const [internalNotes, setInternalNotes, notesSave] = useDebouncedCommit(piece.internalNotes ?? '', v => onUpdate(piece.id, { internalNotes: v || null }))
  const textSaves = [titleSave, designSave, copySave, hashtagsSave, notesSave]

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function toggleNetwork(key) {
    const next = piece.networks.includes(key)
      ? piece.networks.filter(n => n !== key)
      : [...piece.networks, key]
    onUpdate(piece.id, { networks: next })
  }

  function toggleType(key) {
    const next = piece.types.includes(key)
      ? piece.types.filter(t => t !== key)
      : [...piece.types, key]
    onUpdate(piece.id, { types: next })
  }

  async function handleConfirmDelete() {
    setDeleting(true)
    try {
      await onDelete(piece.id)
      onClose()
    } catch { /* el error queda expuesto arriba, en la página */ } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-gray-100 dark:border-gray-700 shrink-0">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <ContentStarButton starred={piece.starred} onClick={() => onStar(piece.id)} disabled={!canEdit} size="w-5 h-5" />
              {canEdit ? (
                <input
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="w-full text-lg font-bold text-gray-900 dark:text-white bg-transparent border-none p-0 focus:ring-0 focus:outline-none"
                />
              ) : (
                <h2 className="text-lg font-bold text-gray-900 dark:text-white truncate">{piece.title}</h2>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1.5">
              <ContentStatusBadge status={piece.status} />
              <ContentNetworkChips networks={piece.networks} />
              {canEdit && <SaveIndicator saves={textSaves} />}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {/* Una pieza puede tener varios tramos de trabajo (ver ContentTaskHistory).
                dashboardSendState decide si ya está en el dashboard del responsable (se
                dice a quién, no se ofrece enviar de nuevo), si otra persona la está
                trabajando, o qué va a hacer el botón. */}
            {sendState.kind === 'sent' && (
              <Link
                to={`/users/${sendState.user.id}`}
                title={`Ya está en el dashboard de ${sendState.user.name}. Ver su perfil`}
                className="flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 hover:bg-green-100 dark:hover:bg-green-900/30 transition-colors whitespace-nowrap"
              >
                <Icon as={Check} size={14} />
                En el dashboard de {sendState.user.name.split(' ')[0]}
                <span className="font-normal text-green-600/80 dark:text-green-400/70">· {TASK_STATUS_TEXT[sendState.status] ?? ''}</span>
              </Link>
            )}
            {sendState.kind === 'working' && (
              <span
                title={`Para pasársela a otra persona, ${sendState.user?.name ?? 'quien la tiene'} tiene que pausarla o completarla`}
                className="flex items-center h-8 px-2.5 rounded-lg text-xs font-medium bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-400 whitespace-nowrap"
              >
                {sendState.user?.name?.split(' ')[0] ?? 'Alguien'} la está trabajando
              </span>
            )}
            {canEdit && sendState.kind === 'button' && (
              <button
                onClick={handleSendToDashboard}
                disabled={sendingToDashboard || sendState.disabled}
                title={sendState.title}
                className="flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium border border-primary-200 dark:border-primary-800 text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                {sendingToDashboard ? 'Enviando…' : sendState.label}
              </button>
            )}
            {canEdit && (
              <button
                onClick={() => setConfirmDelete(true)}
                title="Eliminar pieza"
                className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
              >
                <Icon as={Trash2} size={15} />
              </button>
            )}
            <button
              onClick={onClose}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            >
              <Icon as={X} size={16} />
            </button>
          </div>
        </div>

        {dashboardError && (
          <div className="px-5 py-1.5 bg-red-50 dark:bg-red-900/20 border-b border-red-100 dark:border-red-800/50 text-xs text-red-600 dark:text-red-400 shrink-0">
            {dashboardError}
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 px-5 pt-3 shrink-0">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors ${
                tab === t.id
                  ? 'border-primary-600 text-primary-600 dark:text-primary-400'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}`}
            >
              {t.label}
              {t.id === 'comentarios' && comments.length > 0 && (
                <span className="ml-1 text-xs text-gray-400 dark:text-gray-500">{comments.length}</span>
              )}
            </button>
          ))}
        </div>

        {/* Contenido */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {tab === 'detalles' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
              {/* Visor + galería + uploader */}
              <div className="sm:col-span-2 space-y-2">
                {activeAsset ? (
                  <div className="relative aspect-video rounded-xl bg-black/90 overflow-hidden flex items-center justify-center">
                    {activeAsset.kind !== 'link' && (
                      <a
                        href={activeAsset.downloadUrl}
                        download={activeAsset.fileName || undefined}
                        title="Descargar archivo"
                        className="absolute top-2 right-2 z-10 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-black/60 hover:bg-black/80 text-white transition-colors"
                      >
                        ⬇️ Descargar
                      </a>
                    )}
                    {activeAsset.kind === 'video' ? (
                      <video
                        key={activeAsset.id}
                        src={activeAsset.url}
                        controls
                        preload="metadata"
                        poster={activeAsset.posterUrl || undefined}
                        className="w-full h-full object-contain"
                      />
                    ) : activeAsset.kind === 'link' ? (
                      activeAssetDrive ? (
                        <>
                          <a
                            href={activeAsset.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={activeAsset.url}
                            className="absolute top-2 left-2 z-10 flex items-center gap-1 max-w-[75%] px-2.5 py-1.5 rounded-lg text-xs font-medium bg-black/60 hover:bg-black/80 text-white transition-colors"
                          >
                            <Icon as={Link2} size={14} className="shrink-0" />
                            <span className="truncate">{activeAsset.url}</span>
                          </a>
                          <iframe
                            src={driveEmbedUrl(activeAssetDrive)}
                            className="w-full h-full"
                            style={{ border: 0 }}
                            allow="autoplay"
                            loading="lazy"
                            title="Google Drive"
                          />
                        </>
                      ) : (
                        <a
                          href={activeAsset.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex flex-col items-center gap-2 text-gray-300 hover:text-white transition-colors px-4 text-center"
                        >
                          <Icon as={Link2} size={32} className="text-gray-400" />
                          <span className="text-sm break-all">{activeAsset.fileName || activeAsset.url}</span>
                        </a>
                      )
                    ) : (
                      <img src={activeAsset.url} alt="" className="w-full h-full object-contain" />
                    )}
                  </div>
                ) : !canEdit ? (
                  <div className="aspect-video rounded-xl bg-gray-50 dark:bg-gray-900/40 border border-dashed border-gray-200 dark:border-gray-700 flex items-center justify-center">
                    <span className="text-sm text-gray-400 dark:text-gray-500">Sin archivos</span>
                  </div>
                ) : null}

                {piece.assetsPurgedAt && piece.assets.length === 0 && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Los archivos de esta pieza se borraron en la limpieza anual de Contenido ({fmtRetentionDate(piece.assetsPurgedAt)}).
                  </p>
                )}

                <ContentAssetGallery
                  assets={piece.assets}
                  activeId={activeAssetId}
                  onSelectActive={setActiveAssetId}
                  onReorder={handleReorderAsset}
                  onDelete={handleDeleteAsset}
                  canEdit={canEdit}
                />

                {canEdit && (
                  <ContentAssetUploader
                    projectId={piece.projectId}
                    pieceId={piece.id}
                    onUploaded={handleAssetUploaded}
                    onOpenLibrary={() => setFileBrowserOpen(true)}
                    libraryDisabled={piece.status === 'publicado'}
                  />
                )}

                {/* Archivos del proyecto ya vinculados — lista aparte de las tarjetas de arriba */}
                {piece.files.length > 0 && (
                  <div className="pt-1">
                    <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">Vinculados desde Nube</p>
                    {filesError && <p className="text-xs text-red-600 dark:text-red-400 mb-1.5">{filesError}</p>}
                    <div className="space-y-1">
                      {piece.files.map(link => (
                        <div key={link.id} className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-900/40 group">
                          <button
                            onClick={() => handleOpenLinkedFile(link.file)}
                            className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                            title={link.file.name}
                          >
                            {link.file.url || link.file.posterUrl ? (
                              <img
                                src={link.file.url || link.file.posterUrl}
                                alt=""
                                className="w-7 h-7 rounded object-cover shrink-0"
                              />
                            ) : (
                              <Icon as={iconFor(link.file.mimeType)} size={15} className="text-gray-400" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm text-gray-700 dark:text-gray-200 truncate">{link.file.name}</span>
                              <span className="block text-[11px] text-gray-400 dark:text-gray-500">
                                {fmtBytes(link.file.sizeBytes)}{link.linkedBy ? ` · vinculado por ${link.linkedBy.name}` : ''}
                              </span>
                            </span>
                          </button>
                          {canEdit && (
                            <button
                              onClick={() => handleUnlinkFile(link.file.id)}
                              className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-500 transition-opacity shrink-0 text-sm"
                              title="Desvincular"
                            >
                              <Icon as={X} size={16} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className={LABEL}>Estado</label>
                <select
                  value={piece.status}
                  onChange={e => onUpdate(piece.id, { status: e.target.value })}
                  disabled={!canEdit}
                  className={INPUT}
                >
                  {CONTENT_STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </div>

              <div>
                <label className={LABEL}>Fecha de publicación</label>
                <input
                  type="datetime-local"
                  value={toLocalInput(piece.scheduledAt)}
                  onChange={e => onUpdate(piece.id, { scheduledAt: e.target.value ? new Date(e.target.value).toISOString() : null })}
                  disabled={!canEdit}
                  className={INPUT}
                />
              </div>

              <div>
                <label className={LABEL}>Responsable</label>
                <ContentOwnerSelect
                  members={members}
                  clientContacts={clientContacts}
                  owner={piece.owner}
                  ownerContact={piece.ownerContact}
                  onChange={patch => onUpdate(piece.id, patch)}
                  disabled={!canEdit}
                />
              </div>

              {canEdit && piece.currentTask && (
                <div className="sm:col-span-2">
                  <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium ${
                    piece.currentTask.status === 'COMPLETED'
                      ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                      : piece.currentTask.status === 'IN_PROGRESS'
                        ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400'
                        : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>
                    {piece.currentTask.status === 'COMPLETED' ? (
                      'Tramo completado'
                    ) : piece.currentTask.status === 'IN_PROGRESS' ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-primary-500 animate-pulse" />
                        {(piece.owner?.name ?? 'Alguien') + ' está trabajando en esto ahora'}
                      </>
                    ) : (
                      'En el dashboard de ' + (piece.owner?.name ?? '—')
                    )}
                  </span>
                </div>
              )}

              <ContentTaskHistory tasks={piece.tasks} />

              <div className="sm:col-span-2">
                <label className={LABEL}>Tipo <span className="italic text-gray-400">(podés elegir más de uno, ej. Historia + Post)</span></label>
                <div className="flex flex-wrap gap-1.5">
                  {CONTENT_TYPES.map(t => (
                    <button
                      key={t.key}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => toggleType(t.key)}
                      className={`text-xs px-2.5 py-1 rounded-full border transition-colors disabled:cursor-not-allowed ${
                        piece.types.includes(t.key)
                          ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-200 dark:border-primary-800 text-primary-700 dark:text-primary-400'
                          : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'}`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className={LABEL}>Redes</label>
                <div className="flex flex-wrap gap-1.5">
                  {CONTENT_NETWORKS.map(n => (
                    <button
                      key={n.key}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => toggleNetwork(n.key)}
                      className={`text-xs px-2.5 py-1 rounded-full border transition-colors disabled:cursor-not-allowed ${
                        piece.networks.includes(n.key)
                          ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-200 dark:border-primary-800 text-primary-700 dark:text-primary-400'
                          : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'}`}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className={LABEL}>Detalles de diseño <span className="italic text-gray-400">(interno, el cliente nunca los ve)</span></label>
                <RichTextEditor
                  defaultContent={designDetails}
                  onChange={setDesignDetails}
                  editable={canEdit}
                  autoFocus={false}
                  minHeight={280}
                  resizable
                />
              </div>

              <div className="sm:col-span-2">
                <label className={LABEL}>Copy</label>
                <textarea
                  value={copy}
                  onChange={e => setCopy(e.target.value)}
                  disabled={!canEdit}
                  rows={4}
                  placeholder="Texto del posteo…"
                  className={`${INPUT} resize-y`}
                />
              </div>

              <div className="sm:col-span-2">
                <label className={LABEL}>Hashtags</label>
                <input
                  value={hashtags}
                  onChange={e => setHashtags(e.target.value)}
                  disabled={!canEdit}
                  placeholder="#marca #lanzamiento"
                  className={INPUT}
                />
              </div>

              <div className="sm:col-span-2">
                <label className={LABEL}>Notas internas <span className="italic text-gray-400">(el cliente nunca las ve)</span></label>
                <textarea
                  value={internalNotes}
                  onChange={e => setInternalNotes(e.target.value)}
                  disabled={!canEdit}
                  rows={5}
                  className={`${INPUT} resize-y`}
                />
              </div>
            </div>
          )}

          {tab === 'comentarios' && (
            <ContentCommentThread
              comments={comments}
              visibility="all"
              postVisibility="internal"
              clientRecipients={clientRecipients}
              currentUserId={currentUserId}
              isAdmin={isAdmin}
              members={members}
              canPost={canEdit}
              onSubmit={addComment}
              onDelete={removeComment}
              emptyLabel="Sin comentarios todavía."
            />
          )}

          {tab === 'historial' && (
            <ContentHistoryList events={events} loading={historyLoading} error={historyError} />
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmDelete}
        title="Eliminar pieza"
        message={`Se va a eliminar «${piece.title}» y todo su historial. Esta acción no se puede deshacer.`}
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDelete(false)}
      />

      {fileBrowserOpen && (
        <ContentFileBrowserModal
          projectId={piece.projectId}
          linkedFileIds={linkedFileIds}
          onLink={handleLinkFile}
          onClose={() => setFileBrowserOpen(false)}
        />
      )}
    </div>
  )
}
