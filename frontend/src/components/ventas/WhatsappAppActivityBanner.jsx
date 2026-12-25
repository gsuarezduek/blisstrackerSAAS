import { useState } from 'react'
import { Smartphone } from 'lucide-react'
import { Icon } from '../ui/Icon'
import api from '../../api/client'
import { useWorkspace } from '../../context/WorkspaceContext'
import { appInactivityStatus, META_CUTOFF_DAYS } from '../../lib/whatsappAppActivity'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

// Recordatorio de abrir la app de WhatsApp Business en un número con Coexistence:
// Meta corta la conexión con la API si el celular pasa ~14 días sin abrir la app.
// BlissTracker solo ve los mensajes mandados desde el celular (ecos), así que
// "Ya abrí la app" cubre el caso de abrirla sin mandar nada. Ámbar desde los 10
// días, rojo desde los 12 (lib/whatsappAppActivity.js, espejo del cron que avisa
// en la campana y por mail: services/whatsappAppActivity.service.js).
export default function WhatsappAppActivityBanner({ account, onConfirmed }) {
  const { basePath } = useWhatsappScope()
  const tz = useWorkspace()?.workspace?.timezone
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const status = appInactivityStatus(account, new Date(), tz)
  if (!status) return null

  async function confirm() {
    setSaving(true)
    setError(null)
    try {
      const { data } = await api.post(`${basePath}/account/app-opened`)
      onConfirmed?.(data)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar. Probá de nuevo.')
    } finally {
      setSaving(false)
    }
  }

  const red = status.stage >= 2
  const deadline = status.daysLeft > 0
    ? `Meta lo desconecta si el celular pasa unos ${META_CUTOFF_DAYS} días sin abrir la app: quedan unos ${status.daysLeft}.`
    : `Meta lo desconecta cuando el celular pasa unos ${META_CUTOFF_DAYS} días sin abrir la app, así que puede pasar en cualquier momento.`
  const toneClass = red
    ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
    : 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
  const buttonClass = red
    ? 'border-red-300 dark:border-red-700 hover:bg-red-100 dark:hover:bg-red-900/40'
    : 'border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/40'

  return (
    <div role="alert" className={`flex items-start gap-2 px-4 py-2.5 border-b text-sm ${toneClass}`}>
      <Icon as={Smartphone} size={16} className="flex-shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="font-medium">Abrí la app de WhatsApp Business en el celular</p>
        <p className="text-xs mt-0.5 opacity-90">
          Hace {status.days} días que no vemos actividad desde la app. {deadline} Alcanza con abrirla; si la abriste sin mandar nada, avisanos acá.
        </p>
        {error && <p className="text-xs mt-1 font-medium">{error}</p>}
      </div>
      <button
        type="button"
        onClick={confirm}
        disabled={saving}
        className={`flex-shrink-0 px-3 py-1 text-xs font-medium rounded-lg border disabled:opacity-50 ${buttonClass}`}
      >
        {saving ? 'Guardando…' : 'Ya abrí la app'}
      </button>
    </div>
  )
}
