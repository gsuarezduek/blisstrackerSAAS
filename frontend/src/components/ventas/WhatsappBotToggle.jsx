import { useState } from 'react'
import api from '../../api/client'
import useMyAgents, { agentName } from '../../hooks/useMyAgents'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

// Quién atiende una conversación puntual — compartido entre el inbox
// (WhatsappTab) y el panel embebido en el lead (WhatsappLeadCard). Tres estados:
//  - Bot: responde solo los mensajes entrantes (botEnabled).
//  - Vos / el equipo: una persona tomó el control, el bot no responde.
//  - Agente «X» (`agentControl` = { id, label }): un agente de IA conectado por
//    MCP la atiende — el agente tiene prioridad sobre el bot. Queda así cuando el
//    agente responde o toma el control, o cuando la persona se la asigna desde acá.
// Sin agentes propios es el toggle de siempre (Tomar el control / Devolver al
// bot), y no se renderiza si además el workspace no tiene el bot activado. Con
// agentes, un selector permite asignarle la conversación a uno de ellos aunque
// el bot esté apagado en el workspace.
//
// Devolvérsela al bot abre un diálogo: una indicación para esta conversación
// ("ofrecele turno el martes", va al contexto del bot) y "responder ahora" el
// último mensaje del contacto. `onChanged(botEnabled, agentControl,
// agentControlName, { botStoppedReason, botNote })`.

// Por qué el bot dejó de atenderla (WhatsappConversation.botStoppedReason).
export const STOP_REASON_LABEL = {
  human_reply: 'El bot se retiró porque respondió una persona',
  app_echo: 'El bot se retiró porque respondieron desde el celular',
  escalation: 'El bot pasó la conversación a un humano',
  manual: 'Una persona tomó el control',
  agent: 'La tomó un agente de IA',
  blocked: 'La conversación está bloqueada',
}

const MAX_NOTE = 500

function DelegateToBotDialog({ initialNote, saving, error, onCancel, onConfirm }) {
  const [note, setNote] = useState(initialNote || '')
  const [replyNow, setReplyNow] = useState(true)
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onCancel}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md p-5" onClick={e => e.stopPropagation()} role="dialog" aria-label="Devolver al bot">
        <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-3">Devolver al bot</h3>
        <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Indicación para el bot en esta conversación (opcional)</span>
        <textarea
          value={note}
          onChange={e => setNote(e.target.value)}
          maxLength={MAX_NOTE}
          rows={3}
          autoFocus
          placeholder="Ej. ofrecele turno el martes a la tarde"
          className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
        />
        <label className="flex items-start gap-2 mt-3 cursor-pointer">
          <input type="checkbox" checked={replyNow} onChange={e => setReplyNow(e.target.checked)} className="w-4 h-4 rounded mt-0.5" />
          <span className="text-sm text-gray-700 dark:text-gray-300">
            Que responda ahora
            <span className="block text-xs text-gray-400 dark:text-gray-500">Si el último mensaje es del contacto y la ventana de 24 h sigue abierta, aunque esté fuera de horario.</span>
          </span>
        </label>
        {error && <p className="text-sm text-red-600 dark:text-red-400 mt-3">{error}</p>}
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" onClick={onCancel} className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg">Cancelar</button>
          <button
            type="button"
            onClick={() => onConfirm({ botNote: note.trim(), replyNow })}
            disabled={saving}
            className="px-3 py-1.5 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50 rounded-lg"
          >
            {saving ? 'Guardando…' : 'Devolver al bot'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function WhatsappBotToggle({ conversationId, botEnabled, agentControl, agentControlName, botStoppedReason, botNote, workspaceBotEnabled, onChanged }) {
  const { basePath } = useWhatsappScope()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [delegating, setDelegating] = useState(false)
  const [notice, setNotice] = useState(null)
  const myAgents = useMyAgents()
  if (!workspaceBotEnabled && myAgents.length === 0) return null

  async function save(body) {
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const { data } = await api.patch(`${basePath}/conversations/${conversationId}/bot`, body)
      onChanged?.(data.botEnabled, data.agentControl ?? null, data.agentControlName ?? null, {
        botStoppedReason: data.botStoppedReason ?? null, botNote: data.botNote ?? null,
      })
      setDelegating(false)
      if (body.botEnabled && body.replyNow) setNotice(data.replying ? 'El bot está respondiendo…' : 'No había un mensaje del contacto para responder.')
      return true
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo cambiar quién atiende la conversación')
      return false
    } finally {
      setSaving(false)
    }
  }

  const byAgent = !botEnabled && agentControl
  const botActive = workspaceBotEnabled && botEnabled

  const chipTitle = botActive
    ? `El bot responde automáticamente los mensajes entrantes${botNote ? ` — indicación: ${botNote}` : ''}`
    : byAgent ? `El agente de IA «${agentName(agentControl, agentControlName)}» atiende esta conversación${workspaceBotEnabled ? ' — el bot no responde acá' : ''}`
    : workspaceBotEnabled ? `${STOP_REASON_LABEL[botStoppedReason] || 'Un humano tomó el control'} — el bot no responde acá`
    : 'La atiende el equipo'

  const chip = (
    <span
      className={`text-[11px] px-2 py-1 rounded-full font-medium truncate max-w-[12rem] ${
        botActive
          ? 'bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-400'
          : byAgent
            ? 'bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-400'
            : 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400'
      }`}
      title={chipTitle}
    >
      {botActive ? (botNote ? 'Bot · con indicación' : 'Bot') : byAgent ? `Agente «${agentName(agentControl, agentControlName)}»` : 'Vos'}
    </span>
  )

  const dialog = delegating && (
    <DelegateToBotDialog
      initialNote={botNote}
      saving={saving}
      error={error}
      onCancel={() => { setDelegating(false); setError(null) }}
      onConfirm={({ botNote: note, replyNow }) => save({ botEnabled: true, botNote: note, replyNow })}
    />
  )
  const status = (!delegating && (error || notice)) && (
    <span className={`text-[11px] ${error ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>{error || notice}</span>
  )

  if (myAgents.length === 0) {
    return (
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {chip}
        <button
          onClick={() => (botEnabled ? save({ botEnabled: false }) : setDelegating(true))}
          disabled={saving}
          className="text-[11px] px-2 py-1 rounded-full border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
        >
          {botEnabled ? 'Tomar el control' : 'Devolver al bot'}
        </button>
        {status}
        {dialog}
      </div>
    )
  }

  const value = botActive ? 'bot' : byAgent ? `agent:${agentControl.id}` : 'me'
  // Si la tiene tomada el agente de otra persona, se muestra como opción (no se
  // puede elegir: solo se le asignan conversaciones a los agentes propios).
  const foreignAgent = byAgent && !myAgents.some(a => a.id === agentControl.id) ? agentControl : null

  function handleChange(e) {
    const next = e.target.value
    if (next === value) return
    if (next === 'bot') return setDelegating(true)
    if (next === 'me') return save({ botEnabled: false })
    save({ botEnabled: false, agentId: Number(next.slice('agent:'.length)) })
  }

  return (
    <div className="flex items-center gap-1.5 flex-shrink-0">
      {chip}
      <select
        value={value}
        onChange={handleChange}
        disabled={saving}
        aria-label="Quién atiende esta conversación"
        title="Quién atiende esta conversación"
        className="text-[11px] px-2 py-1 rounded-full border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 disabled:opacity-50"
      >
        {workspaceBotEnabled && <option value="bot">La atiende el bot</option>}
        <option value="me">La atiendo yo</option>
        {myAgents.map(a => (
          <option key={a.id} value={`agent:${a.id}`}>La atiende mi agente «{agentName(a)}»</option>
        ))}
        {foreignAgent && (
          <option value={`agent:${foreignAgent.id}`} disabled>Agente «{agentName(foreignAgent, agentControlName)}»</option>
        )}
      </select>
      {status}
      {dialog}
    </div>
  )
}
