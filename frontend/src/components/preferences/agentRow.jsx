import { useState } from 'react'
import { Webhook, AlarmClock, AlertTriangle, ChevronRight, Share2 } from 'lucide-react'
import api from '../../api/client'
import { invalidateAgentRoster } from '../../hooks/useAgentRoster'
import { Link } from 'react-router-dom'
import { Icon } from '../ui/Icon'
import AgentAvatar from '../ui/AgentAvatar'
import RoleBadge from '../RoleBadge'
import { OverflowMenu } from '../ui/OverflowMenu'
import { AgentChannels } from './agentChannels'
import { WAKE_UI_ENABLED } from '../../utils/agentWake'

// Cada cuánto, como mucho, se le recuerda al agente que registre en qué está
// trabajando si no tiene ninguna tarea en curso (backend: mcp/workReminder.js).
export const REMINDER_OPTIONS = [
  { value: 15,  label: 'cada 15 min' },
  { value: 30,  label: 'cada 30 min' },
  { value: 60,  label: 'cada 1 h' },
  { value: 120, label: 'cada 2 h' },
  { value: 240, label: 'cada 4 h' },
  { value: 0,   label: 'nunca' },
]

export function fmtDate(d) {
  return new Date(d).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function timeAgo(dateStr) {
  if (!dateStr) return 'nunca'
  const diff = Math.floor((Date.now() - new Date(dateStr)) / 1000)
  if (diff < 60) return 'hace un momento'
  if (diff < 3600) return `hace ${Math.floor(diff / 60)} min`
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)}h`
  if (diff < 86400 * 7) return `hace ${Math.floor(diff / 86400)} día${Math.floor(diff / 86400) > 1 ? 's' : ''}`
  return fmtDate(dateStr)
}

// Si el token no está entrando. Son dos situaciones distintas y la diferencia es lo
// que hay que hacer:
//   - revocado con intentos: el conector sigue apuntando a un token dado de baja.
//   - activo que nunca entró: lo más común es que se haya pegado mal al copiarlo.
// Un token que recibe rechazos por un valor que no coincide con ninguno NO aparece acá:
// ese rechazo llega sin identidad y no cuelga de ninguna fila (ver mcp/auth.js).
export function tokenAlertKind(token) {
  if (token.revokedAt && token.authFailures?.[0]) return 'revoked-retrying'
  if (!token.revokedAt && !token.lastUsedAt) return 'never-connected'
  return null
}

export function TokenAlert({ token }) {
  const kind = tokenAlertKind(token)
  const failure = token.authFailures?.[0]
  if (kind === 'revoked-retrying') {
    return (
      <p className="mt-1.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-md px-2 py-1.5">
        Un conector sigue intentando entrar con este token revocado:{' '}
        <strong>{failure.attempts} {failure.attempts === 1 ? 'intento' : 'intentos'}</strong>, el último {timeAgo(failure.lastAt)}
        {failure.ip ? ` desde ${failure.ip}` : ''}. Generá uno nuevo y pegalo en su configuración.
      </p>
    )
  }
  if (kind === 'never-connected') {
    return (
      <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded-md px-2 py-1.5">
        Todavía no se conectó ninguna vez. Si ya lo configuraste, revisá que esté pegado completo
        en el conector — un token incompleto se rechaza igual que uno inexistente.
      </p>
    )
  }
  return null
}

// Íconos de estado de la fila compacta: lo que hoy está configurado sin tener que
// desplegarla. Con `title` para que se entiendan al pasar el mouse.
function StatusIcons({ token }) {
  const alert = tokenAlertKind(token)
  return (
    <span className="flex items-center gap-1.5 text-gray-400 dark:text-gray-500">
      {token.webhookUrl && <span title="Tiene webhook de novedades"><Icon as={Webhook} size={14} /></span>}
      {WAKE_UI_ENABLED && token.wakeEnabled && <span title="Despertador encendido"><Icon as={AlarmClock} size={14} /></span>}
      {token.shareable && token.shareUrl && <span title="Compartido con el equipo"><Icon as={Share2} size={14} /></span>}
      {alert && (
        <span className="text-amber-500" title={alert === 'never-connected' ? 'Todavía no se conectó nunca' : 'Un conector insiste con un token revocado'}>
          <Icon as={AlertTriangle} size={14} />
        </span>
      )}
    </span>
  )
}

/**
 * Fila compacta de un agente activo. Al hacer clic se despliega lo que antes estaba
 * siempre abierto (recordatorio, canales de aviso y alerta del token).
 * El menú "⋯" va envuelto para que su click no despliegue la fila: los eventos de
 * React suben por el árbol de componentes aunque el menú se dibuje en un portal.
 */
export function AgentRow({
  token, expanded, onToggle, onMove, onDuplicate, onRotate, onRevoke, onReminderChange, onSaved,
  busy, savingReminder, draggable = false, onDragStart,
  selectable = false, selected = false, onSelect, dormant = false,
}) {
  return (
    <div
      className="rounded-lg bg-gray-50 dark:bg-gray-700/50"
      draggable={draggable}
      onDragStart={onDragStart}
      data-testid={`agent-row-${token.id}`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}
        className="flex items-center gap-2.5 px-3 py-2 cursor-pointer"
      >
        {selectable && (
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onSelect?.()}
            onClick={e => e.stopPropagation()}
            onKeyDown={e => e.stopPropagation()}
            aria-label={`Seleccionar ${token.label || 'agente'}`}
            className="rounded border-gray-300 text-primary-600 focus:ring-primary-500 flex-shrink-0"
          />
        )}
        <Icon as={ChevronRight} size={14} className={`text-gray-400 flex-shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
        <AgentAvatar agent={token} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">{token.label || '(sin nombre)'}</span>
            {token.teamRole && <RoleBadge role={token.teamRole} linkToRole={false} className="flex-shrink-0" />}
            {dormant && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-gray-200 dark:bg-gray-600 text-gray-600 dark:text-gray-300 flex-shrink-0"
                title="Sin uso hace más de 30 días">
                Dormido
              </span>
            )}
          </div>
          <p className="text-xs text-gray-400 dark:text-gray-500 truncate">
            {token.description ? `${token.description} · ` : ''}Último uso: {timeAgo(token.lastUsedAt)}
          </p>
        </div>
        <StatusIcons token={token} />
        <div onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
          <OverflowMenu items={busy ? [] : [
            { label: 'Mover a…', onClick: onMove },
            { label: 'Duplicar…', onClick: onDuplicate },
            { label: 'Rotar token', onClick: onRotate },
            { label: 'Revocar', onClick: onRevoke, danger: true },
          ]} />
        </div>
      </div>

      {expanded && (
        <div className="px-3 pb-3 pl-10">
          <p className="text-xs text-gray-400 dark:text-gray-500">
            <Link to={`/agentes/${token.id}`} className="hover:text-primary-600 dark:hover:text-primary-400 hover:underline">Ver ficha del agente</Link>
          </p>
          <label className="flex flex-wrap items-center gap-1.5 mt-1.5 text-xs text-gray-500 dark:text-gray-400"
            title="Si el agente usa BlissTracker sin tener ninguna tarea en curso, se le recuerda que registre en qué está trabajando">
            Recordarle registrar lo que hace
            <select
              value={token.workReminderMins ?? 30}
              onChange={e => onReminderChange(Number(e.target.value))}
              disabled={savingReminder}
              className="text-xs px-1.5 py-0.5 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 disabled:opacity-50"
            >
              {REMINDER_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <TokenAlert token={token} />
          <AgentChannels token={token} onSaved={onSaved} />
          <AgentShareSettings token={token} onSaved={onSaved} />
        </div>
      )}
    </div>
  )
}

/**
 * "Compartir con el equipo" (ver "Agentes compartidos" en docs/claude/agentes-ia.md).
 * Arranca apagado. Encendido, se carga el link para compartir del agente (el de Grok u
 * otro cliente) y sus compañeros de proyecto lo ven con "Agregar a mi cuenta". Apagarlo
 * no borra el link: queda guardado para volver a encenderlo.
 * Guarda por PATCH /agents/:id (dueño o admin, como el resto de la identidad).
 */
export function AgentShareSettings({ token, onSaved }) {
  const [url, setUrl] = useState(token.shareUrl || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedMsg, setSavedMsg] = useState('')

  async function save(body) {
    setSaving(true)
    setError('')
    setSavedMsg('')
    try {
      const { data } = await api.patch(`/agents/${token.id}`, body)
      invalidateAgentRoster()
      // La respuesta es la forma pública (sin URL si está apagado): la URL guardada se
      // conserva del lado del dueño.
      onSaved({
        id: token.id,
        shareable: data.shareable,
        shareUrl: body.shareUrl !== undefined ? (body.shareUrl.trim() || null) : token.shareUrl,
      })
      if (body.shareUrl !== undefined) setSavedMsg('Guardado')
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  const dirty = url.trim() !== (token.shareUrl || '')

  return (
    <div className="mt-2 border-t border-gray-200 dark:border-gray-600 pt-2">
      <label className="flex items-start gap-2 text-xs text-gray-600 dark:text-gray-300 cursor-pointer">
        <input
          type="checkbox"
          role="switch"
          checked={!!token.shareable}
          disabled={saving}
          onChange={e => save({ shareable: e.target.checked })}
          className="mt-0.5 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
        />
        <span>
          <span className="font-medium">¿Es un agente que podés compartir con el equipo?</span>
          <span className="block text-gray-400 dark:text-gray-500">
            Tus compañeros de proyecto lo van a ver con un botón para agregarlo a su propia cuenta.
          </span>
        </span>
      </label>
      {token.shareable && (
        <div className="mt-2 pl-6">
          <label htmlFor={`share-url-${token.id}`} className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
            Pegá el link para compartir de tu agente en Grok
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={`share-url-${token.id}`}
              type="url"
              value={url}
              onChange={e => { setUrl(e.target.value); setSavedMsg('') }}
              placeholder="https://grok.com/…"
              className="flex-1 min-w-[12rem] px-2.5 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
            <button type="button" disabled={saving || !dirty} onClick={() => save({ shareUrl: url })}
              className="text-xs px-3 py-1.5 rounded-lg font-medium bg-primary-600 hover:bg-primary-700 text-white disabled:opacity-50">
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
          {!token.shareUrl && !dirty && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Sin el link, el equipo todavía no lo ve como compartido.</p>
          )}
          {savedMsg && <p className="text-xs text-green-600 dark:text-green-400 mt-1">{savedMsg}</p>}
        </div>
      )}
      {error && <p className="text-xs text-red-500 mt-1" role="alert">{error}</p>}
    </div>
  )
}
