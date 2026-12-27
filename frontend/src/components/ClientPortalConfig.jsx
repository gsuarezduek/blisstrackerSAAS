import { useState, useEffect, useCallback, useRef } from 'react'
import api from '../api/client'
import ConfirmModal from './ConfirmModal'
import ClientPortalContacts from './ClientPortalContacts'
import HowToButton from './HowToButton'
import { useFeatureFlag } from '../hooks/useFeatureFlag'

const API = import.meta.env.VITE_API_URL || ''

// Mismas claves que SECTION_KEYS en backend/src/controllers/monthlyReport.controller.js
// (labels/iconos espejo de SECTION_CATALOG en marketing/InformesTabParts.jsx).
const LIVE_SECTIONS = [
  { key: 'objectives',  label: 'Objetivos'},
  { key: 'analytics',   label: 'Analítica web (GA4)'},
  { key: 'performance', label: 'Performance web'},
  { key: 'geo',         label: 'Presencia en IA (GEO)'},
  { key: 'seo',         label: 'Rendimiento del sitio (Search Console)'},
  { key: 'keywords',    label: 'Posicionamiento SEO (keywords)'},
  { key: 'authority',   label: 'Autoridad y enlaces'},
  { key: 'email',       label: 'Email marketing'},
  { key: 'instagram',   label: 'Instagram'},
  { key: 'tiktok',      label: 'TikTok'},
  { key: 'linkedin',    label: 'LinkedIn'},
  { key: 'facebook',    label: 'Facebook'},
  { key: 'metaAds',     label: 'Meta Ads'},
  { key: 'googleAds',   label: 'Google Ads'},
  { key: 'chatgptAds',  label: 'ChatGPT Ads'},
  { key: 'competitors', label: 'Competidores'},
  { key: 'tasks',       label: 'Trabajo realizado'},
]

// Espejo de NON_MARKETING_SECTION_KEYS en backend/src/controllers/monthlyReport/_shared.js:
// la única sección de arriba que no es de Marketing. Con Marketing apagado para esta
// cuenta (ver concepto "Secciones por proyecto (Marketing, Contenido, Briefs)") es la única que se puede
// ofrecer — y el backend filtra igual lo que el cliente ve, por si quedó algo guardado.
const NON_MARKETING_SECTION_KEYS = ['tasks']

// Configuración del portal de cliente (Info → antes de Equipo). Acceso externo,
// por proyecto, a Informes + Briefs (abierto), Datos Actuales (con código OTP) y,
// si el módulo Contenido está habilitado, el calendario de piezas (aprobación).
// Los contactos autorizados (multi-contacto) se administran en ClientPortalContacts,
// con sus propios endpoints — no dependen de este "Guardar".
export default function ClientPortalConfig({
  projectId, canEdit, filesEnabled,
  contenidoEnabled: projectContenido = true,
  marketingEnabled: projectMarketing = true,
  whatsappEnabled: projectWhatsapp = false,
}) {
  const { enabled: contenidoFlag } = useFeatureFlag('contenido')
  // WhatsApp en el portal: el flag del workspace y la sección prendida en el
  // proyecto. Sin las dos, el toggle no aparece (como Nube con filesEnabled).
  const { enabled: whatsappFlag } = useFeatureFlag('whatsapp_proyectos')
  const whatsappAvailable = whatsappFlag && projectWhatsapp
  // Dos capas: el flag dice si el workspace tiene el módulo, el toggle del proyecto
  // si esta cuenta lo usa (ver concepto "Secciones por proyecto (Marketing, Contenido, Briefs)").
  const contenidoEnabled = contenidoFlag && projectContenido
  const liveSectionOptions = projectMarketing
    ? LIVE_SECTIONS
    : LIVE_SECTIONS.filter(s => NON_MARKETING_SECTION_KEYS.includes(s.key))
  const liveSectionKeys = liveSectionOptions.map(s => s.key)
  const [portal,  setPortal]  = useState(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState(null)
  const [saving,  setSaving]  = useState(false)
  const [error,   setError]   = useState('')
  const [copied,  setCopied]  = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [bannerUploading, setBannerUploading] = useState(false)
  const [bannerKey,       setBannerKey]       = useState(0)   // fuerza recarga de la preview tras subir
  const [bannerError,     setBannerError]     = useState('')
  const bannerInputRef = useRef()

  const loadPortal = useCallback(() => (
    api.get(`/projects/${projectId}/client-portal`)
      .then(r => setPortal(r.data.portal))
      .catch(() => setPortal(null))
  ), [projectId])

  useEffect(() => {
    setLoading(true)
    loadPortal().finally(() => setLoading(false))
  }, [loadPortal])

  function openEdit() {
    setDraft(portal
      ? { slug: portal.slug, active: portal.active, contentEnabled: portal.contentEnabled, showMeetings: portal.showMeetings, showTeam: portal.showTeam, showObjectives: portal.showObjectives, showFiles: portal.showFiles, whatsappEnabled: portal.whatsappEnabled === true, liveSections: portal.liveSections }
      // showFiles arranca en `true` para portales nuevos (a diferencia de los
      // demás show* opt-in): decisión explícita de que la Nube se vea desde el
      // inicio en proyectos nuevos, sin que el admin tenga que acordarse de
      // tildarla. Un portal ya existente respeta lo que tenga guardado.
      : { slug: '', active: true, contentEnabled: false, showMeetings: false, showTeam: false, showObjectives: false, showFiles: true, whatsappEnabled: false, liveSections: [] })
    setError('')
    setEditing(true)
  }

  function toggleSection(key) {
    setDraft(prev => ({
      ...prev,
      liveSections: prev.liveSections.includes(key)
        ? prev.liveSections.filter(k => k !== key)
        : [...prev.liveSections, key],
    }))
  }

  async function handleSave() {
    setSaving(true); setError('')
    try {
      const { data } = await api.put(`/projects/${projectId}/client-portal`, {
        slug:           draft.slug.trim().toLowerCase(),
        active:         draft.active,
        contentEnabled: draft.contentEnabled,
        showMeetings:   draft.showMeetings,
        showTeam:       draft.showTeam,
        showObjectives: draft.showObjectives,
        showFiles:      draft.showFiles,
        whatsappEnabled: draft.whatsappEnabled,
        liveSections:   draft.liveSections,
      })
      setPortal(data.portal)
      setEditing(false)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally { setSaving(false) }
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      await api.delete(`/projects/${projectId}/client-portal`)
      setPortal(null); setEditing(false)
    } finally {
      setDeleting(false)
      setConfirmDelete(false)
    }
  }

  async function handleBannerFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setBannerUploading(true); setBannerError('')
    try {
      const fd = new FormData()
      fd.append('image', file)
      await api.post(`/projects/${projectId}/client-portal/banner`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      setPortal(prev => prev ? { ...prev, hasBanner: true } : prev)
      setBannerKey(k => k + 1)
    } catch (err) {
      setBannerError(err.response?.data?.error || 'Error al subir la imagen')
    } finally {
      setBannerUploading(false)
      e.target.value = ''
    }
  }

  async function handleBannerDelete() {
    await api.delete(`/projects/${projectId}/client-portal/banner`)
    setPortal(prev => prev ? { ...prev, hasBanner: false } : prev)
  }

  function copyLink() {
    navigator.clipboard.writeText(portal.publicUrl)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (loading) return null
  if (!canEdit && !portal) return null

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Cliente</p>
          <HowToButton topic="portal.config" />
        </div>
        {canEdit && !editing && (
          <button onClick={openEdit} className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium">
            {portal ? 'Editar' : '+ Configurar acceso'}
          </button>
        )}
      </div>

      {!editing && portal && (
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${portal.active
                ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400'}`}>
                {portal.active ? 'Activo' : 'Inactivo'}
              </span>
              <span className="text-sm text-gray-600 dark:text-gray-400">
                {portal.contactCount} contacto{portal.contactCount === 1 ? '' : 's'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <code className="text-xs bg-gray-50 dark:bg-gray-900 px-2 py-1 rounded flex-1 truncate">{portal.publicUrl}</code>
              <button onClick={copyLink} className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium shrink-0">
                {copied ? '¡Copiado!' : 'Copiar link'}
              </button>
            </div>
            <p className="text-xs text-gray-400 dark:text-gray-500">
              Datos Actuales: {(() => {
                // Cuenta solo lo que el cliente puede llegar a ver: con Marketing
                // apagado, el backend filtra sus secciones aunque sigan guardadas.
                const n = portal.liveSections.filter(k => liveSectionKeys.includes(k)).length
                return n > 0 ? `${n} secciones habilitadas` : 'ninguna sección habilitada'
              })()}
              {contenidoEnabled && (portal.contentEnabled ? ' · Contenido visible' : ' · Contenido oculto')}
              {portal.showMeetings && ' · Próxima reunión visible'}
              {portal.showTeam && ' · Equipo visible'}
              {portal.showObjectives && ' · Objetivos visibles'}
              {portal.showFiles && ' · Nube visible'}
              {whatsappAvailable && portal.whatsappEnabled && ' · WhatsApp visible'}
            </p>
          </div>

          {canEdit && (
            <div className="pt-2 border-t border-gray-100 dark:border-gray-700">
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">Imagen hero del portal</p>
              <div className="flex items-center gap-3">
                <div className="w-24 h-14 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shrink-0 flex items-center justify-center">
                  {portal.hasBanner ? (
                    <img
                      key={bannerKey}
                      src={`${API}/api/public/client-portal-banner/${portal.slug}?t=${bannerKey}`}
                      alt=""
                      className="w-full h-full object-cover"
                      onError={() => setPortal(prev => prev ? { ...prev, hasBanner: false } : prev)}
                    />
                  ) : (
                    <span className="text-[10px] text-gray-400">Sin imagen</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => bannerInputRef.current?.click()}
                    disabled={bannerUploading}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                  >
                    {bannerUploading ? 'Subiendo...' : portal.hasBanner ? 'Cambiar' : 'Subir imagen'}
                  </button>
                  {portal.hasBanner && (
                    <button type="button" onClick={handleBannerDelete} className="text-xs text-red-600 hover:text-red-700 font-medium">
                      Quitar
                    </button>
                  )}
                </div>
                <input ref={bannerInputRef} type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={handleBannerFile} />
              </div>
              {bannerError && <p className="text-xs text-red-600 mt-1.5">{bannerError}</p>}
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-1.5">Se usa como fondo del encabezado en todo el portal. PNG, JPG o WebP · máx. 5 MB.</p>
            </div>
          )}

          <div className="pt-2 border-t border-gray-100 dark:border-gray-700">
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">Contactos autorizados</p>
            <ClientPortalContacts projectId={projectId} contacts={portal.contacts} canEdit={canEdit} onChanged={loadPortal} whatsapp={whatsappAvailable && portal.whatsappEnabled === true} />
          </div>
        </div>
      )}

      {!editing && !portal && canEdit && (
        <p className="text-sm text-gray-400 dark:text-gray-500 italic">Sin portal configurado. El cliente no tiene acceso externo.</p>
      )}

      {editing && draft && (
        <div className="space-y-3">
          <div>
            <label className="text-xs text-gray-500 dark:text-gray-400 block mb-1">Link (slug)</label>
            <input
              value={draft.slug}
              onChange={e => setDraft(prev => ({ ...prev, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))}
              placeholder="ej: kahuak"
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-900 rounded-lg"
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.active}
              onChange={e => setDraft(prev => ({ ...prev, active: e.target.checked }))}
              className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">Portal activo</span>
          </label>
          {contenidoEnabled && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={draft.contentEnabled}
                onChange={e => setDraft(prev => ({ ...prev, contentEnabled: e.target.checked }))}
                className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">Mostrar el calendario de contenido en el portal</span>
            </label>
          )}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.showMeetings}
              onChange={e => setDraft(prev => ({ ...prev, showMeetings: e.target.checked }))}
              className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">Mostrar la próxima reunión con el cliente en "Inicio" (fecha y título, sin notas)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.showTeam}
              onChange={e => setDraft(prev => ({ ...prev, showTeam: e.target.checked }))}
              className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">Mostrar el equipo del proyecto en "Tu equipo" (foto, nombre y rol)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.showObjectives}
              onChange={e => setDraft(prev => ({ ...prev, showObjectives: e.target.checked }))}
              className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">Mostrar el cumplimiento de objetivos en "Inicio"</span>
          </label>
          {filesEnabled && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={draft.showFiles}
                onChange={e => setDraft(prev => ({ ...prev, showFiles: e.target.checked }))}
                className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">Mostrar el repositorio de Nube del proyecto (solo lectura, mismos archivos que ve el equipo)</span>
            </label>
          )}
          {whatsappAvailable && (
            <label className="flex items-start gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={draft.whatsappEnabled}
                onChange={e => setDraft(prev => ({ ...prev, whatsappEnabled: e.target.checked }))}
                className="mt-0.5 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">
                Mostrar el WhatsApp del proyecto
                <span className="block text-xs text-gray-400 dark:text-gray-500">Cada contacto necesita además su permiso: ver y responder la bandeja, o entrenar el bot.</span>
              </span>
            </label>
          )}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1.5">Secciones habilitadas para "Datos Actuales"</p>
            <div className="flex flex-wrap gap-1.5">
              {liveSectionOptions.map(s => (
                <label
                  key={s.key}
                  className={`flex items-center gap-1 text-xs px-2 py-1 rounded-full border cursor-pointer select-none ${
                    draft.liveSections.includes(s.key)
                      ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-200 dark:border-primary-800 text-primary-700 dark:text-primary-400'
                      : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'}`}
                >
                  <input type="checkbox" className="hidden" checked={draft.liveSections.includes(s.key)} onChange={() => toggleSection(s.key)} />
                  {s.label}
                </label>
              ))}
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={handleSave}
              disabled={saving}
              className="text-sm px-3 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
            >
              {saving ? 'Guardando...' : 'Guardar'}
            </button>
            <button
              onClick={() => setEditing(false)}
              className="text-sm px-3 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
            >
              Cancelar
            </button>
            {portal && (
              <button onClick={() => setConfirmDelete(true)} className="text-sm px-3 py-1.5 text-red-600 hover:text-red-700 ml-auto">
                Eliminar portal
              </button>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmDelete}
        title="Eliminar portal de cliente"
        message="El cliente pierde el acceso de inmediato."
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  )
}
