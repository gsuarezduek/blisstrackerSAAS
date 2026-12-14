import { useEffect, useState } from 'react'
import api from '../../api/client'

// Link de seguimiento de WhatsApp (admin): el link que va en los botones del
// sitio y en las campañas, más el snippet que conserva UTM/gclid/referrer de la
// primera visita y reescribe solo los botones de WhatsApp existentes. Cada clic
// deja "(ref: CÓDIGO)" en el mensaje y el webhook atribuye la conversación.
// Ver backend/src/controllers/whatsapp/clickToChatPublic.controller.js.
export default function WhatsappClickToChatModal({ onClose }) {
  const [info, setInfo] = useState(null)
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(null)

  function apply(data) {
    const c = data?.clickToChat || null
    setInfo(c)
    setPhone(c?.customPhone || '')
    setMessage(c?.customMessage || '')
  }

  useEffect(() => {
    api.get('/whatsapp/account').then(({ data }) => apply(data)).catch(() => setError('No se pudo cargar la configuración'))
  }, [])

  async function save(e) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const { data } = await api.patch('/whatsapp/account/click-to-chat', { phone, message })
      apply(data)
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

  const snippetTag = info ? `<script src="${info.snippetUrl}" async></script>` : ''
  const exampleLink = info ? `${info.url}?utm_source=instagram&utm_medium=social&utm_campaign=bio` : ''

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1">Link de seguimiento</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          Sabé de dónde viene cada conversación nueva. Los anuncios click-to-WhatsApp de Meta se detectan solos;
          para el resto (Google Ads, orgánico, redes, email) los botones de WhatsApp tienen que pasar por este link.
        </p>

        {!info ? (
          <p className="text-sm text-gray-400">{error || 'Cargando…'}</p>
        ) : (
          <div className="space-y-5">
            {!info.phone && (
              <p className="text-xs px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300">
                Falta el número: cargalo abajo (con código de país) o en "Editar" de la cuenta. Sin número el link no funciona.
              </p>
            )}

            <section>
              <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">1. En el sitio: pegá este script</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                Una vez, antes de <code>&lt;/body&gt;</code> (o desde Google Tag Manager). Guarda los UTM, el gclid y de dónde vino
                la primera visita, y hace que todos los botones que apuntan a wa.me o api.whatsapp.com pasen por el link. No hace falta tocar los botones.
              </p>
              <CopyBox text={snippetTag} copied={copied === 'snippet'} onCopy={() => copy('snippet', snippetTag)} />
            </section>

            <section>
              <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">2. En campañas, bios y emails: usá el link directo</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                Sumale los UTM de cada lugar donde lo pongas. Ejemplo:
              </p>
              <CopyBox text={exampleLink} copied={copied === 'link'} onCopy={() => copy('link', exampleLink)} />
            </section>

            <form onSubmit={save} className="space-y-3 border-t border-gray-100 dark:border-gray-700 pt-4">
              <label className="block">
                <span className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Número de destino</span>
                <input
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder={info.phone ? `${info.phone} (el de la cuenta)` : '5492611234567'}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-400"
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
                  className="w-full px-3 py-2 text-sm rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-400"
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
                <div className="flex gap-2">
                  <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-xl">
                    Cerrar
                  </button>
                  <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50 rounded-xl">
                    {saving ? 'Guardando…' : 'Guardar'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}

function CopyBox({ text, copied, onCopy }) {
  return (
    <div className="flex items-start gap-2">
      <code className="flex-1 min-w-0 text-[11px] px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 break-all select-all">
        {text}
      </code>
      <button type="button" onClick={onCopy} className="shrink-0 text-xs px-2.5 py-2 rounded-lg bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-400 hover:bg-primary-100 font-medium">
        {copied ? 'Copiado' : 'Copiar'}
      </button>
    </div>
  )
}
