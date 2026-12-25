import { useEffect, useState } from 'react'
import api from '../../api/client'
import CopyBox from './CopyBox'

// Bloque "Botones de WhatsApp" de Configuración → Sitio web (admin): número y
// mensaje del link de seguimiento, el link directo para campañas/bios/emails y
// cuántos clics y conversaciones atribuidas hubo. El script que reescribe los
// botones del sitio se muestra arriba, en ConfiguracionSitioWeb (es el mismo que
// completa el formulario). Cada clic deja "(ref: CÓDIGO)" en el mensaje y el
// webhook atribuye la conversación.
// Ver backend/src/controllers/whatsapp/clickToChatPublic.controller.js.
export default function ConfiguracionWhatsappLink() {
  const [state, setState] = useState('loading') // loading | ready | no-account | unavailable
  const [info, setInfo] = useState(null)
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(null)

  function apply(data) {
    const c = data?.clickToChat || null
    setInfo(c)
    setPhone(c?.customPhone || '')
    setMessage(c?.customMessage || '')
    setState(c ? 'ready' : 'no-account')
  }

  useEffect(() => {
    api.get('/whatsapp/account')
      .then(({ data }) => apply(data))
      // 403/404: el módulo de WhatsApp no está habilitado para este workspace.
      .catch(() => setState('unavailable'))
  }, [])

  async function save(e) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const { data } = await api.patch('/whatsapp/account/click-to-chat', { phone, message })
      apply(data)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  async function copy(key, text) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      setTimeout(() => setCopied(c => (c === key ? null : c)), 1500)
    } catch { /* sin permiso de portapapeles: el texto queda a la vista para copiarlo a mano */ }
  }

  const header = (
    <>
      <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">Botones de WhatsApp</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
        Con el script instalado, los botones del sitio que apuntan a wa.me o api.whatsapp.com pasan por el link de seguimiento
        y cada conversación nueva queda con su origen. Los anuncios click-to-WhatsApp de Meta se detectan solos, sin script.
      </p>
    </>
  )

  if (state === 'loading') return <div>{header}<p className="text-xs text-gray-400">Cargando…</p></div>
  if (state === 'unavailable' || state === 'no-account') {
    return (
      <div>
        {header}
        <p className="text-xs px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-900/40 text-gray-500 dark:text-gray-400">
          {state === 'no-account'
            ? 'Todavía no hay un WhatsApp conectado: conectalo desde la pestaña WhatsApp y vuelve a aparecer acá.'
            : 'El módulo WhatsApp no está habilitado en este workspace.'}
          {' '}El script igual sirve para el formulario.
        </p>
      </div>
    )
  }

  const exampleLink = `${info.url}?utm_source=instagram&utm_medium=social&utm_campaign=bio`

  return (
    <div>
      {header}
      {!info.phone && (
        <p className="text-xs px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 mb-3">
          Falta el número: cargalo abajo (con código de país) o en "Editar" de la cuenta, en la pestaña WhatsApp. Sin número el link no funciona.
        </p>
      )}

      <p className="text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">En campañas, bios y emails: usá el link directo</p>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">Sumale los UTM de cada lugar donde lo pongas. Ejemplo:</p>
      <CopyBox text={exampleLink} copied={copied === 'link'} onCopy={() => copy('link', exampleLink)} />

      <form onSubmit={save} className="space-y-3 mt-4">
        <label className="block">
          <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Número de destino</span>
          <input
            value={phone}
            onChange={e => setPhone(e.target.value)}
            placeholder={info.phone ? `${info.phone} (el de la cuenta)` : '5492611234567'}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
          />
          <span className="block text-[11px] text-gray-400 dark:text-gray-500 mt-0.5">Vacío = el número de la cuenta conectada.</span>
        </label>
        <label className="block">
          <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Mensaje que queda escrito</span>
          <textarea
            value={message}
            onChange={e => setMessage(e.target.value)}
            rows={2}
            maxLength={500}
            placeholder={info.defaultMessage}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
          />
          <span className="block text-[11px] text-gray-400 dark:text-gray-500 mt-0.5">
            Se le agrega "(ref: CÓDIGO)" al final: es lo que vincula la conversación con el clic. Si el botón del sitio ya traía un texto, se usa ese.
          </span>
        </label>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-gray-400 dark:text-gray-500">
            Últimos 30 días: {info.clicks30d} clic{info.clicks30d === 1 ? '' : 's'} · {info.conversations30d} conversaci{info.conversations30d === 1 ? 'ón' : 'ones'} atribuida{info.conversations30d === 1 ? '' : 's'}
          </p>
          <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50 rounded-xl">
            {saving ? 'Guardando…' : saved ? 'Guardado' : 'Guardar'}
          </button>
        </div>
      </form>
    </div>
  )
}
