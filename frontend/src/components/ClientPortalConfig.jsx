import { useState, useEffect, useCallback, useRef } from 'react'
import api from '../api/client'
import ClientPortalContacts from './ClientPortalContacts'
import HowToButton from './HowToButton'
import LoadingSpinner from './LoadingSpinner'
import PortalVisibility from './clientPortal/PortalVisibility'
import PortalAppearance, { cleanSlug } from './clientPortal/PortalAppearance'
import { buildPortalGroups, suggestSlug } from './clientPortal/portalSections'
import { Toggle } from '../pages/preferences/shared'
import { useFeatureFlag } from '../hooks/useFeatureFlag'

const amberBox = 'text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl px-3 py-2'

function Card({ title, subtitle, children }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4 sm:p-5">
      {title && <h2 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h2>}
      {subtitle && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{subtitle}</p>}
      <div className={title ? 'mt-4' : ''}>{children}</div>
    </div>
  )
}

function CreatePortal({ projectId, project, onCreated }) {
  const [slug, setSlug]     = useState(() => suggestSlug(project.name))
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState('')

  async function handleCreate(e) {
    e.preventDefault()
    setSaving(true); setError('')
    try {
      // La Nube arranca visible en un portal nuevo (decisión explícita); el resto,
      // oculto hasta que alguien lo prenda.
      await api.put(`/projects/${projectId}/client-portal`, { slug, active: true, showFiles: true, liveSections: [] })
      await onCreated()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo crear el portal')
      setSaving(false)
    }
  }

  return (
    <Card title="Portal del cliente" subtitle="Una página propia para que el cliente vea sus informes, apruebe contenido y encuentre sus archivos. Entra con su email, sin contraseña.">
      <form onSubmit={handleCreate} className="space-y-3">
        <div>
          <label htmlFor="new-portal-slug" className="text-sm font-medium text-gray-800 dark:text-gray-200 block mb-1">Dirección del link</label>
          <input
            id="new-portal-slug" value={slug} onChange={e => setSlug(cleanSlug(e.target.value))} placeholder="ej: kahuak"
            className="w-full max-w-xs px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 rounded-lg"
          />
        </div>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <button type="submit" disabled={saving || slug.length < 3} className="text-sm px-3 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors">
          {saving ? 'Creando...' : 'Crear portal'}
        </button>
        <p className="text-xs text-gray-500 dark:text-gray-400">Nadie entra hasta que cargues un contacto. Después elegís qué ve.</p>
      </form>
    </Card>
  )
}

/**
 * Pestaña "Portal del cliente" de la ficha del proyecto: qué ve el cliente, quién
 * entra y cómo se ve. Cada interruptor se guarda al tocarlo (PATCH con solo ese
 * campo). Lo que no se puede prender se muestra igual, con el motivo y dónde se
 * destraba: esconderlo hacía que nadie encontrara cómo habilitarlo.
 */
export default function ClientPortalConfig({ project, canEdit, isAdmin, onGoSettings }) {
  const projectId = project.id
  const { enabled: contenidoFlag, loading: contenidoLoading } = useFeatureFlag('contenido')
  const { enabled: whatsappFlag, loading: whatsappLoading }   = useFeatureFlag('whatsapp_proyectos')
  const [portal, setPortal]   = useState(null)
  const [counts, setCounts]   = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [error, setError]     = useState('')
  const [copied, setCopied]   = useState(false)

  // Lo último que se ve en pantalla, sincrónico: dos toques seguidos se calculan
  // uno sobre el otro y no los dos sobre el mismo render.
  const portalRef = useRef(null)
  const queueRef  = useRef(Promise.resolve())
  const pendingRef = useRef(0)

  const applyPortal = useCallback(next => { portalRef.current = next; setPortal(next) }, [])
  const patchLocal  = useCallback(patch => {
    if (portalRef.current) applyPortal({ ...portalRef.current, ...patch })
  }, [applyPortal])

  const load = useCallback(async () => {
    try {
      const { data } = await api.get(`/projects/${projectId}/client-portal`, { params: { counts: 1 } })
      applyPortal(data.portal)
      setCounts(data.counts || null)
      setLoadError(false)
    } catch { setLoadError(true) }
  }, [projectId, applyPortal])

  useEffect(() => {
    setLoading(true)
    load().finally(() => setLoading(false))
  }, [load])

  // `change` recibe el portal actual y devuelve solo lo que cambia. Los guardados
  // salen de a uno, en orden, para que el último toque sea el que queda.
  function save(change) {
    const patch = change(portalRef.current)
    setError('')
    patchLocal(patch)
    pendingRef.current += 1
    queueRef.current = queueRef.current.then(async () => {
      try {
        await api.patch(`/projects/${projectId}/client-portal`, patch)
        pendingRef.current -= 1
      } catch (err) {
        pendingRef.current -= 1
        setError(err.response?.data?.error || 'No se pudo guardar el cambio')
        // Volver a lo que quedó guardado de verdad.
        if (pendingRef.current === 0) await load()
      }
    })
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(portal.publicUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { setError('No se pudo copiar el link') }
  }

  if (loading || contenidoLoading || whatsappLoading) return <LoadingSpinner className="py-12" />
  if (loadError && !portal) {
    return (
      <Card>
        <p className="text-sm text-gray-600 dark:text-gray-300">No se pudo cargar la configuración del portal.</p>
        <button type="button" onClick={load} className="mt-2 text-sm text-primary-600 dark:text-primary-400 hover:underline font-medium">Reintentar</button>
      </Card>
    )
  }
  if (!portal) {
    return canEdit
      ? <CreatePortal projectId={projectId} project={project} onCreated={load} />
      : <Card title="Portal del cliente"><p className="text-sm text-gray-500 dark:text-gray-400">Este proyecto todavía no tiene portal. Lo puede crear un admin o alguien del equipo.</p></Card>
  }

  const groups  = buildPortalGroups({ portal, counts, project, contenidoFlag, whatsappFlag })
  const rows    = groups.flatMap(g => g.rows)
  const visible = rows.filter(r => r.status === 'visible').length
  const hasContacts = portal.contacts.some(c => c.active)

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-1.5 min-w-0">
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">Portal del cliente</h2>
            <HowToButton topic="portal.config" />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-sm text-gray-600 dark:text-gray-300">{portal.active ? 'Activo' : 'Apagado'}</span>
            <Toggle label="Portal activo" on={portal.active} disabled={!canEdit} onToggle={() => save(p => ({ active: !p.active }))} />
          </div>
        </div>
        <div className="flex items-center gap-3 mt-3">
          <code className="text-xs bg-gray-50 dark:bg-gray-900 dark:text-gray-300 px-2 py-1.5 rounded flex-1 min-w-0 truncate">{portal.publicUrl}</code>
          <button type="button" onClick={copyLink} className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium shrink-0">
            {copied ? '¡Copiado!' : 'Copiar link'}
          </button>
          <a href={portal.publicUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium shrink-0">Abrir</a>
        </div>
        {!portal.active && <p className={`${amberBox} mt-3`}>El portal está apagado: el cliente no puede entrar. Abajo ves lo que mostraría al prenderlo.</p>}
        {portal.active && !hasContacts && <p className={`${amberBox} mt-3`}>Nadie puede entrar todavía: falta un contacto activo en "Quién entra".</p>}
      </Card>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800 rounded-xl px-3 py-2">{error}</p>
      )}

      <Card
        title="Qué ve el cliente"
        subtitle={`${visible} de ${rows.length} secciones a la vista, en el mismo orden que en el portal.${canEdit ? ' Los cambios se guardan solos.' : ''}`}
      >
        <PortalVisibility groups={groups} portal={portal} project={project} canEdit={canEdit} isAdmin={isAdmin} onSave={save} onGoSettings={onGoSettings} />
      </Card>

      <Card title="Quién entra" subtitle="Cada persona entra con su email y un código que le llega por mail.">
        <ClientPortalContacts
          projectId={projectId} contacts={portal.contacts} canEdit={canEdit}
          // Después de los guardados en curso: si no, la recarga pisaría un interruptor recién tocado.
          onChanged={() => queueRef.current.then(load)}
          approval={rows.some(r => r.key === 'content' && r.on)}
          whatsapp={rows.some(r => r.key === 'whatsapp' && r.on)}
        />
      </Card>

      {canEdit && (
        <Card title="Imagen y link">
          <PortalAppearance
            key={portal.slug} projectId={projectId} portal={portal} onPortalChange={patchLocal}
            onDeleted={() => { applyPortal(null) }}
          />
        </Card>
      )}
    </div>
  )
}
