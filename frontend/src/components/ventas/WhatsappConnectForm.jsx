import { useState } from 'react'
import api from '../../api/client'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

// Conecta (o edita) el WhatsApp del workspace pegando las credenciales
// obtenidas del dashboard del BSP (hoy: Chakra, Admin ▸ Team ▸ Secrets) —
// mismo patrón que el "Token de Business Manager" ya usado para Meta
// Ads/Instagram/Facebook, no un redirect OAuth (el embedded signup
// multi-tenant de Chakra no está confirmado, ver Fase 1 del plan de
// WhatsApp). Solo admin/owner (ver whatsapp.routes.js).
//
// `initialAccount` (opcional): si se pasa, el form arranca en modo edición —
// prellena los campos no sensibles (nunca los secretos, el backend no los
// devuelve) y accessToken/webhookSecret quedan opcionales: dejarlos vacíos
// conserva lo ya guardado en vez de pisarlo.
//
// "Coexistence": el número también se usa desde la app de WhatsApp Business del
// celular. Prende el recordatorio de abrir la app (Meta corta la conexión con la
// API si pasa ~14 días sin abrirse; services/whatsappAppActivity.service.js). Se
// prende solo con el primer mensaje mandado desde el celular, pero si la app casi
// no se usa ese mensaje puede no llegar nunca: por eso se puede marcar acá.
export default function WhatsappConnectForm({ onClose, onConnected, initialAccount }) {
  const { basePath, isSales } = useWhatsappScope()
  const isEdit = Boolean(initialAccount)
  const [form, setForm] = useState({
    id: initialAccount?.id || null,
    phoneNumberId: initialAccount?.phoneNumberId || '',
    wabaId: initialAccount?.wabaId || '',
    displayPhoneNumber: initialAccount?.displayPhoneNumber || '',
    pluginId: initialAccount?.pluginId || '',
    accessToken: '',
    webhookSecret: '',
    coexistence: Boolean(initialAccount?.coexistence),
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  function set(field) {
    return (e) => setForm(f => ({ ...f, [field]: e.target.value }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.phoneNumberId.trim() || !form.pluginId.trim()) {
      setError('phoneNumberId y Plugin ID son obligatorios')
      return
    }
    if (!isEdit && !form.accessToken.trim()) {
      setError('accessToken es obligatorio para conectar por primera vez')
      return
    }
    // Sin el secret, el webhook no puede verificar que los mensajes vengan de
    // Chakra (el backend lo exige al conectar un número).
    if (!isEdit && !form.webhookSecret.trim()) {
      setError('El Webhook Secret es obligatorio para conectar un número')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const { data } = await api.post(`${basePath}/account`, form)
      onConnected(data)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo conectar la cuenta')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      {/* Con los requisitos de un proyecto el contenido es más alto que la pantalla:
          tope de alto + scroll adentro, y los botones quedan fijos abajo. */}
      <div
        className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto p-6 pb-0"
        onClick={e => e.stopPropagation()}
        data-testid="whatsapp-connect-panel"
      >
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">{isEdit ? 'Editar conexión de WhatsApp' : 'Conectar WhatsApp'}</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          {isEdit
            ? 'Los campos de token/secret quedan vacíos por seguridad — dejalos así si no cambiaron.'
            : 'Pegá los datos del número que diste de alta en tu dashboard de Chakra (Admin ▸ WhatsApp Setup / Admin ▸ Team ▸ Secrets).'}
        </p>

        {!isSales && !isEdit && <ProjectNumberRequirements />}

        <form onSubmit={handleSubmit} className="space-y-3">
          <Field
            label="Phone Number ID *"
            value={form.phoneNumberId}
            onChange={set('phoneNumberId')}
            placeholder="1300293189836092"
            hint="El ID técnico numérico (metadata.phone_number_id en el payload de Meta) — NO el número en formato +54 9 11..., ese va en el campo de abajo."
          />
          <Field label="WABA ID" value={form.wabaId} onChange={set('wabaId')} placeholder="identifica la cuenta ante los webhooks" />
          <Field label="Número (informativo)" value={form.displayPhoneNumber} onChange={set('displayPhoneNumber')} placeholder="+54 9 11 2233-4455" />
          <Field label="Plugin ID *" value={form.pluginId} onChange={set('pluginId')} placeholder="UUID del plugin de WhatsApp en Chakra" />
          <Field label={isEdit ? 'Access Token (dejar vacío para no cambiar)' : 'Access Token *'} value={form.accessToken} onChange={set('accessToken')} placeholder="token permanente" secret />
          <Field label={isEdit ? 'Webhook Secret (dejar vacío para no cambiar)' : 'Webhook Secret *'} value={form.webhookSecret} onChange={set('webhookSecret')} placeholder="para verificar la firma del webhook" secret />

          <label className="flex items-start gap-2 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={form.coexistence}
              onChange={e => setForm(f => ({ ...f, coexistence: e.target.checked }))}
              className="mt-0.5 rounded border-gray-300 dark:border-gray-600 text-primary-600 focus:ring-primary-400"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">
              El número también se usa desde la app de WhatsApp Business (Coexistence)
              <span className="block text-[11px] text-gray-400 dark:text-gray-500 mt-0.5">
                Meta lo desconecta si el celular pasa unos 14 días sin abrir la app. Te avisamos a los 10 y a los 12 días, en la campana y por mail.
              </span>
            </span>
          </label>

          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

          <div className="sticky bottom-0 -mx-6 px-6 pt-3 pb-6 flex justify-end gap-2 bg-white dark:bg-gray-800 border-t border-gray-100 dark:border-gray-700">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-xl">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50 rounded-xl">
              {saving ? 'Guardando…' : isEdit ? 'Guardar cambios' : 'Conectar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// Lo que tiene que estar listo del lado de Meta antes de conectar el número de un
// cliente (Cuidados 4, 13, 14 y 15 del plan de WhatsApp por proyecto).
function ProjectNumberRequirements() {
  return (
    <div className="mb-4 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-900/20 p-3 text-xs text-amber-900 dark:text-amber-200">
      <p className="font-semibold mb-1.5">Antes de conectar, revisá con el cliente:</p>
      <ul className="list-disc pl-4 space-y-1">
        <li>
          <strong>El número va en el portfolio comercial del cliente</strong>, no en el de la agencia. Meta pone el tope
          diario de mensajes y la calidad por portfolio: si los números de varios clientes comparten uno, se sacan cupo entre sí.
        </li>
        <li>
          <strong>La cuenta del cliente tiene un medio de pago cargado en Meta.</strong> Sin medio de pago, Meta entrega los
          primeros 1.000 mensajes de servicio del mes y después deja de entregarlos.
        </li>
        <li>
          <strong>El WABA tiene suscripto el evento <code>smb_message_echoes</code>.</strong> Sin eso, lo que el equipo del
          cliente responde desde el celular no llega acá y el bot puede pisarse con ellos.
        </li>
        <li>
          <strong>Si usa la app de WhatsApp Business (Coexistence):</strong> hay que abrir la app al menos cada 14 días o Meta
          corta la conexión. En la app se apagan las listas de difusión, los mensajes temporales, las fotos de una sola vista
          y la ubicación en tiempo real.
        </li>
      </ul>
    </div>
  )
}

function Field({ label, value, onChange, placeholder, secret, disabled, hint }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">{label}</span>
      <input
        type={secret ? 'password' : 'text'}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        className="w-full px-3 py-2 text-sm rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-400 disabled:opacity-60"
      />
      {hint && <span className="block text-[11px] text-gray-400 dark:text-gray-500 mt-0.5">{hint}</span>}
    </label>
  )
}
