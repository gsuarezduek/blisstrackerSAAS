import { useEffect, useRef, useState } from 'react'
import api from '../../api/client'
import ConfirmModal from '../ConfirmModal'
import LoadingSpinner from '../LoadingSpinner'
import { fmtBytes } from '../../lib/fileIcons'
import { Check } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { fmtRetentionDate, purgeConfirmMessage } from './contentRetentionText'

/**
 * Limpieza anual de Contenido (Preferencias → Global, solo admin/owner). En enero
 * muestra qué se va a borrar el 1° de febrero, por proyecto, con la descarga en ZIP
 * y el "Borrar ahora". Sin limpieza en curso no muestra nada, salvo el resumen de
 * la última si fue en los últimos 30 días. Ver services/contentRetention.service.js.
 *
 * La descarga pide un link con token y lo abre como descarga nativa del navegador
 * (va directo a disco): un ZIP de un año de videos no entra en la memoria de la
 * pestaña, que es lo que pasaría pidiéndolo por XHR como blob.
 */
export default function ContentRetentionCard() {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(null) // `${projectId}:${part}` | `purge:${projectId}`
  const [confirm, setConfirm] = useState(null) // proyecto a borrar
  const ref = useRef(null)

  function load() {
    return api.get('/workspaces/current/content-retention')
      .then(({ data }) => setStatus(data))
      .catch(() => setStatus({ active: false, last: null, loadError: true }))
  }

  useEffect(() => { load() }, [])

  // El link del mail y de la campana llega con #limpieza-contenido.
  useEffect(() => {
    if (status?.active && window.location.hash === '#limpieza-contenido') {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [status?.active])

  async function download(project, part) {
    setBusy(`${project.projectId}:${part}`); setError('')
    try {
      const { data } = await api.post(
        `/workspaces/current/content-retention/projects/${project.projectId}/download-link`, { part },
      )
      const a = document.createElement('a')
      a.href = `${api.defaults.baseURL}${data.url}`
      a.rel = 'noopener'
      document.body.appendChild(a)
      a.click()
      a.remove()
      // Marca "descargado" en la parte (el servidor la registró al dar el link).
      setStatus(s => ({
        ...s,
        projects: s.projects.map(p => p.projectId !== project.projectId ? p : {
          ...p, parts: p.parts.map(x => x.part === part ? { ...x, downloaded: true } : x),
        }),
      }))
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo preparar la descarga')
    } finally {
      setBusy(null)
    }
  }

  async function purge(project) {
    setBusy(`purge:${project.projectId}`); setError('')
    try {
      await api.post(`/workspaces/current/content-retention/projects/${project.projectId}/purge`)
      setConfirm(null)
      await load()
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudieron borrar los archivos')
    } finally {
      setBusy(null)
    }
  }

  if (!status) return null
  if (!status.active) {
    if (!status.last) return null
    return (
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Limpieza anual de Contenido</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          El {fmtRetentionDate(status.last.purgedAt)} se borraron los archivos de las piezas de {status.last.dataYear} y anteriores
          {status.last.purgedBytes > 0 && <> y se liberaron {fmtBytes(status.last.purgedBytes)}</>}. Las piezas y sus textos siguen en Contenido.
        </p>
      </div>
    )
  }

  const { totals, projects } = status
  const pending = projects.filter(p => p.files > 0)
  const done = projects.filter(p => p.files === 0 && p.purgedAt)

  return (
    <div ref={ref} id="limpieza-contenido" className="bg-white dark:bg-gray-800 rounded-2xl border border-amber-200 dark:border-amber-800/60 p-6 scroll-mt-20">
      <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Limpieza anual de Contenido</h2>
      <p className="text-sm text-gray-600 dark:text-gray-300">
        El <strong>{fmtRetentionDate(status.purgeAfter)}</strong> se borran los archivos subidos desde Contenido de las piezas
        de {status.dataYear} y anteriores: el de la pieza y su copia en la Nube.
      </p>
      <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 mb-4">
        Las piezas, sus textos y sus comentarios quedan. Lo que se subió directo a la Nube no se toca.
      </p>

      {pending.length > 0 ? (
        <p className="text-sm font-medium text-gray-800 dark:text-gray-100 mb-3">
          Se van a borrar {fmtBytes(totals.bytes)} en {totals.files} archivo{totals.files === 1 ? '' : 's'} de {totals.projects} proyecto{totals.projects === 1 ? '' : 's'}.
          {totals.purgedBytes > 0 && <span className="font-normal text-gray-500 dark:text-gray-400"> Ya liberaste {fmtBytes(totals.purgedBytes)}.</span>}
        </p>
      ) : (
        <p className="text-sm text-green-700 dark:text-green-400 mb-3">
          No queda nada por borrar. Se liberaron {fmtBytes(totals.purgedBytes)}.
        </p>
      )}

      {error && <p className="text-sm text-red-600 dark:text-red-400 mb-3">{error}</p>}
      {status.loadError && <p className="text-sm text-red-600 dark:text-red-400 mb-3">No se pudo cargar el detalle.</p>}

      <div className="rounded-xl border border-gray-100 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/60">
        {pending.map(p => (
          <div key={p.projectId} className="px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">
                  {p.name}
                  {!p.projectActive && <span className="ml-2 text-[10px] font-normal text-gray-400 dark:text-gray-500">inactivo</span>}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {fmtBytes(p.bytes)} · {p.files} archivo{p.files === 1 ? '' : 's'} · {p.pieces} pieza{p.pieces === 1 ? '' : 's'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirm(p)}
                disabled={busy === `purge:${p.projectId}`}
                className="shrink-0 text-xs font-medium text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
              >
                Borrar ahora
              </button>
            </div>
            <div className="mt-2 space-y-1">
              {p.parts.map(part => (
                <div key={part.part} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-gray-500 dark:text-gray-400 truncate">
                    {p.parts.length > 1 && <>Parte {part.part} · </>}{part.label} · {fmtBytes(part.bytes)}
                  </span>
                  <button
                    type="button"
                    onClick={() => download(p, part.part)}
                    disabled={busy === `${p.projectId}:${part.part}`}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                  >
                    {part.downloaded && <Icon as={Check} size={12} className="text-green-600 dark:text-green-400" />}
                    {busy === `${p.projectId}:${part.part}` ? 'Preparando…' : part.downloaded ? 'Descargar de nuevo' : 'Descargar ZIP'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))}
        {done.map(p => (
          <div key={p.projectId} className="px-4 py-3 flex items-center justify-between gap-3">
            <span className="text-sm text-gray-500 dark:text-gray-400 truncate">{p.name}</span>
            <span className="text-xs text-green-700 dark:text-green-400 shrink-0">
              Borrado{p.purgedByName ? ` por ${p.purgedByName}` : ''} · {fmtBytes(p.purgedBytes)} liberados
            </span>
          </div>
        ))}
      </div>

      {busy?.startsWith('purge:') && <LoadingSpinner size="sm" className="py-2" />}

      <ConfirmModal
        open={!!confirm}
        title={`Borrar los archivos de ${confirm?.name ?? ''}`}
        message={confirm ? purgeConfirmMessage(confirm, status.dataYear) : ''}
        confirmLabel="Borrar ahora"
        loading={!!busy}
        onConfirm={() => purge(confirm)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  )
}
