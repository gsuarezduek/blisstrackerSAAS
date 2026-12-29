import { useRef, useState } from 'react'
import api from '../../api/client'
import ConfirmModal from '../ConfirmModal'

const API = import.meta.env.VITE_API_URL || ''
const smallBtn = 'text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50'

export const cleanSlug = v => v.toLowerCase().replace(/[^a-z0-9-]/g, '')

/** Imagen, dirección del link y baja del portal: lo que se toca una vez y no se mira más. */
export default function PortalAppearance({ projectId, portal, onPortalChange, onDeleted }) {
  const [slug, setSlug]           = useState(portal.slug)
  const [savingSlug, setSavingSlug] = useState(false)
  const [error, setError]         = useState('')
  const [uploading, setUploading] = useState(false)
  const [bannerKey, setBannerKey] = useState(0) // fuerza recarga de la preview tras subir
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting]   = useState(false)
  const inputRef = useRef()

  const fail = (err, fallback) => setError(err.response?.data?.error || fallback)

  async function saveSlug(e) {
    e.preventDefault()
    setSavingSlug(true); setError('')
    try {
      const { data } = await api.patch(`/projects/${projectId}/client-portal`, { slug })
      onPortalChange({ slug: data.portal.slug, publicUrl: data.portal.publicUrl })
    } catch (err) { fail(err, 'No se pudo cambiar el link') } finally { setSavingSlug(false) }
  }

  async function uploadBanner(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true); setError('')
    try {
      const fd = new FormData()
      fd.append('image', file)
      await api.post(`/projects/${projectId}/client-portal/banner`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      onPortalChange({ hasBanner: true })
      setBannerKey(k => k + 1)
    } catch (err) { fail(err, 'Error al subir la imagen') } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  async function removeBanner() {
    setError('')
    try {
      await api.delete(`/projects/${projectId}/client-portal/banner`)
      onPortalChange({ hasBanner: false })
    } catch (err) { fail(err, 'No se pudo quitar la imagen') }
  }

  async function handleDelete() {
    setDeleting(true); setError('')
    try {
      await api.delete(`/projects/${projectId}/client-portal`)
      onDeleted()
    } catch (err) {
      fail(err, 'No se pudo eliminar el portal')
      setDeleting(false)
      setConfirmDelete(false)
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Imagen de portada</p>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-2">Se ve al ingresar y arriba del Inicio. PNG, JPG o WebP, máx. 5 MB.</p>
        <div className="flex items-center gap-3">
          <div className="w-24 h-14 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shrink-0 flex items-center justify-center">
            {portal.hasBanner ? (
              <img
                key={bannerKey} alt="" className="w-full h-full object-cover"
                src={`${API}/api/public/client-portal-banner/${portal.slug}?t=${bannerKey}`}
                onError={() => onPortalChange({ hasBanner: false })}
              />
            ) : <span className="text-[10px] text-gray-400">Sin imagen</span>}
          </div>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading} className={smallBtn}>
            {uploading ? 'Subiendo...' : portal.hasBanner ? 'Cambiar' : 'Subir imagen'}
          </button>
          {portal.hasBanner && (
            <button type="button" onClick={removeBanner} className="text-xs text-red-600 hover:text-red-700 font-medium">Quitar</button>
          )}
          <input ref={inputRef} type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={uploadBanner} />
        </div>
      </div>

      <form onSubmit={saveSlug}>
        <label htmlFor="portal-slug" className="text-sm font-medium text-gray-800 dark:text-gray-200">Dirección del link</label>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-2">Si la cambiás, los links que ya mandaste dejan de funcionar.</p>
        <div className="flex items-center gap-2">
          <input
            id="portal-slug" value={slug} onChange={e => setSlug(cleanSlug(e.target.value))}
            className="flex-1 min-w-0 max-w-xs px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 rounded-lg"
          />
          {slug !== portal.slug && (
            <button type="submit" disabled={savingSlug || slug.length < 3} className={smallBtn}>
              {savingSlug ? 'Guardando...' : 'Cambiar link'}
            </button>
          )}
        </div>
      </form>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      <button type="button" onClick={() => setConfirmDelete(true)} className="text-xs text-red-600 hover:text-red-700 font-medium">
        Eliminar portal
      </button>

      <ConfirmModal
        open={confirmDelete}
        title="Eliminar portal de cliente"
        message="El cliente pierde el acceso de inmediato y se borran sus contactos. Si solo querés pausarlo, apagalo con el interruptor de arriba."
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  )
}
