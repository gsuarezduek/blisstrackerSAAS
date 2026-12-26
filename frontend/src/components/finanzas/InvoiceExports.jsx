import { useState, useEffect, useRef, useCallback } from 'react'
import api from '../../api/client'

// Zip de facturas en segundo plano (auditoría 8.6, backend services/financeExport.service.js).
// El backend responde 202 con el trabajo y lo arma solo; acá se muestra el progreso,
// se baja apenas termina (si lo pidieron desde esta pantalla) y quedan a mano los de
// las últimas 24 h. Si la persona se va, el aviso de la campana la trae de vuelta.
const POLL_MS = 3000
const MAX_POLL_MS = 20 * 60 * 1000 // el backend da por colgado un zip sin progreso en 30 min
const isActive = j => j.status === 'pending' || j.status === 'running'

export async function downloadExport(job) {
  const { data } = await api.get(`/finanzas/invoices/exports/${job.id}/download`)
  // Navegación real a la URL firmada de R2: el browser baja el archivo sin CORS.
  window.location.assign(data.url)
}

export function useInvoiceExports() {
  const [jobs, setJobs] = useState([])
  const [pollTimedOut, setPollTimedOut] = useState(false)
  const autoDownload = useRef(new Set())   // los pedidos desde esta pantalla
  const pollStart = useRef(null)

  const refresh = useCallback(async () => {
    try {
      const { data } = await api.get('/finanzas/invoices/exports')
      setJobs(data.jobs ?? [])
    } catch { /* carga en segundo plano: sin la barra, nada más */ }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const anyActive = jobs.some(isActive)
  useEffect(() => {
    if (!anyActive) { pollStart.current = null; return }
    pollStart.current ??= Date.now()
    const t = setTimeout(async () => {
      if (Date.now() - pollStart.current > MAX_POLL_MS) { setPollTimedOut(true); return }
      const active = jobs.filter(isActive)
      const updated = await Promise.all(active.map(j =>
        api.get(`/finanzas/invoices/exports/${j.id}`).then(r => r.data.job).catch(() => j)))
      setJobs(prev => prev.map(j => updated.find(u => u.id === j.id) ?? j))
      for (const u of updated) {
        if (u.status === 'completed' && autoDownload.current.delete(u.id)) {
          downloadExport(u).catch(err => alert(err.response?.data?.error || 'No se pudo descargar el zip'))
        }
      }
    }, POLL_MS)
    return () => clearTimeout(t)
  }, [jobs, anyActive])

  /** Arranca un zip; si el backend lo arma en el momento (sin R2) devuelve el Blob. */
  async function start(ids) {
    const res = await api.post('/finanzas/invoices/download-zip', { ids }, { responseType: 'blob' })
    if (res.status !== 202) return res.data
    const { job } = JSON.parse(await res.data.text())
    autoDownload.current.add(job.id)
    pollStart.current = null
    setPollTimedOut(false)
    setJobs(prev => [job, ...prev.filter(j => j.id !== job.id)])
    return null
  }

  return { jobs, start, pollTimedOut }
}

export function InvoiceExportsBar({ jobs, pollTimedOut }) {
  const visible = jobs.filter(j => isActive(j) || j.status === 'completed' || j.status === 'failed').slice(0, 3)
  if (visible.length === 0) return null
  return (
    <div className="space-y-2 mb-3">
      {visible.map(j => (
        <div key={j.id} className="flex items-center gap-3 text-sm rounded-xl px-4 py-2.5 bg-gray-50 dark:bg-gray-900/40 text-gray-700 dark:text-gray-300">
          {isActive(j) ? (
            <span className="flex-1">
              {pollTimedOut
                ? 'El zip está tardando más de lo esperado. Te avisamos en la campana cuando esté.'
                : `Armando el zip de ${j.total} factura${j.total === 1 ? '' : 's'}… ${j.done}/${j.total}`}
            </span>
          ) : j.status === 'completed' ? (
            <>
              <span className="flex-1">
                Zip de {j.total} factura{j.total === 1 ? '' : 's'} listo{j.skipped ? ` (${j.skipped} sin PDF oficial)` : ''}.
              </span>
              <button
                onClick={() => downloadExport(j).catch(err => alert(err.response?.data?.error || 'No se pudo descargar el zip'))}
                className="border border-gray-300 dark:border-gray-600 hover:bg-white dark:hover:bg-gray-800 rounded-lg px-3 py-1 text-xs font-medium"
              >
                Descargar
              </button>
            </>
          ) : (
            <span className="flex-1 text-red-600 dark:text-red-400">{j.errorMsg || 'No se pudo armar el zip.'}</span>
          )}
        </div>
      ))}
    </div>
  )
}
