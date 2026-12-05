import { useState } from 'react'
import api from '../../api/client'
import { timeAgo } from './shared'

// Borrado automático por inactividad (backend: services/inactiveWorkspaces.service.js).
// Lo comparten la tabla de Workspaces (badge) y el detalle del workspace (bloque).

export const EXEMPT_LABELS = {
  billing: 'exento de billing',
  paid:    'tiene suscripción paga',
  manual:  'excluido a mano',
}

const fmtDay = d => new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })

/** Badge de la tabla: eliminación programada, o "se marcaría" si el barrido lo marcaría hoy. */
export function DeletionBadge({ w }) {
  if (w.deletion) {
    const label = w.deletion.reason === 'inactivity' ? 'Se elimina por inactividad' : 'El owner pidió eliminarlo'
    return (
      <span title={`${label} el ${fmtDay(w.deletion.scheduledAt)}`}
        className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 whitespace-nowrap">
        Se elimina el {fmtDay(w.deletion.scheduledAt)}
      </span>
    )
  }
  if (w.inactivity?.eligible) {
    return (
      <span title={`${w.inactivity.inactiveDays} días sin ingresos: el barrido de inactividad lo marcaría`}
        className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 whitespace-nowrap">
        Inactivo · {w.inactivity.inactiveDays} d
      </span>
    )
  }
  return null
}

/** Bloque del detalle del workspace. `onPatched(patch)` actualiza detalle y lista. */
export function InactivityBlock({ workspaceId, detail, onPatched }) {
  const [saving, setSaving] = useState(false)
  const cfg = detail.inactivityConfig || {}
  const st  = detail.inactivity || {}
  const del = detail.deletion

  async function handleCancel() {
    const msg = del.reason === 'inactivity'
      ? 'Quitar la marca de inactividad. El reloj arranca de nuevo desde hoy: no se vuelve a marcar hasta que pasen otra vez los días sin ingresos. ¿Continuar?'
      : 'Cancelar la eliminación que pidió el owner. ¿Continuar?'
    if (!confirm(msg)) return
    setSaving(true)
    try {
      await api.delete(`/superadmin/workspaces/${workspaceId}/deletion-request`)
      onPatched({ deletion: null, inactivity: { ...st, eligible: false, inactiveDays: 0 } })
    } catch (err) {
      alert(err.response?.data?.error || 'Error al cancelar')
    } finally { setSaving(false) }
  }

  async function handleToggleExempt() {
    const next = !detail.inactivityDeletionExempt
    setSaving(true)
    try {
      await api.patch(`/superadmin/workspaces/${workspaceId}/inactivity-exempt`, { exempt: next })
      // Excluirlo levanta una marca de inactividad (no una solicitud del owner).
      const deletion = next && del?.reason === 'inactivity' ? null : del
      const exempt = next ? 'manual' : (st.exempt === 'manual' ? null : st.exempt)
      onPatched({
        inactivityDeletionExempt: next,
        deletion,
        inactivity: { ...st, exempt, eligible: next ? false : st.eligible },
      })
    } catch (err) {
      alert(err.response?.data?.error || 'Error al guardar')
    } finally { setSaving(false) }
  }

  let status
  if (del) {
    status = (
      <span className="font-medium text-red-600 dark:text-red-400">
        {del.reason === 'inactivity' ? 'Marcado por inactividad' : 'El owner pidió eliminarlo'} · se elimina el {fmtDay(del.scheduledAt)}
      </span>
    )
  } else if (st.exempt) {
    status = <span className="font-medium text-gray-700 dark:text-gray-300">No se borra nunca ({EXEMPT_LABELS[st.exempt]})</span>
  } else if (st.eligible) {
    status = (
      <span className="font-medium text-amber-600 dark:text-amber-400">
        {cfg.enabled ? 'Se marca en el próximo barrido (10:00)' : 'Se marcaría si se prende el borrado automático'}
      </span>
    )
  } else {
    status = <span className="font-medium text-gray-700 dark:text-gray-300">Activo</span>
  }

  return (
    <div className="bg-gray-50 dark:bg-gray-700/40 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">Inactividad</h3>
        <span className="text-xs text-gray-400">
          Borrado automático {cfg.enabled ? 'prendido' : 'apagado'} · {cfg.days} días sin ingresos + {cfg.graceDays} de aviso
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
        <span className="text-gray-500 dark:text-gray-400">Último ingreso</span>
        <span className="font-medium text-gray-800 dark:text-gray-200" title={detail.lastLoginAt ? new Date(detail.lastLoginAt).toLocaleString('es-AR') : undefined}>
          {detail.lastLoginAt ? timeAgo(detail.lastLoginAt) : 'nunca'}
        </span>
        <span className="text-gray-500 dark:text-gray-400">Días sin actividad</span>
        <span className="font-medium text-gray-800 dark:text-gray-200">{st.inactiveDays ?? '—'}</span>
        <span className="text-gray-500 dark:text-gray-400">Estado</span>
        {status}
      </div>
      <div className="flex flex-wrap gap-2">
        {del && (
          <button onClick={handleCancel} disabled={saving}
            className="px-3 py-1.5 text-sm font-medium rounded-lg bg-green-600 hover:bg-green-700 text-white disabled:opacity-40 transition-colors">
            {del.reason === 'inactivity' ? 'Quitar la marca' : 'Cancelar la eliminación'}
          </button>
        )}
        {st.exempt !== 'billing' && st.exempt !== 'paid' && (
          <button onClick={handleToggleExempt} disabled={saving}
            title="Un workspace excluido nunca se marca por inactividad, aunque nadie entre."
            className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors disabled:opacity-40 ${
              detail.inactivityDeletionExempt
                ? 'bg-green-600 hover:bg-green-700 text-white'
                : 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200'
            }`}>
            {detail.inactivityDeletionExempt ? 'Excluido del borrado automático' : 'Excluir del borrado automático'}
          </button>
        )}
      </div>
    </div>
  )
}
