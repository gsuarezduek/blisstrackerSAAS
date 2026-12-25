import { useEffect, useState } from 'react'
import api from '../../api/client'
import CopyBox from './CopyBox'
import ConfiguracionFormularioWeb from './ConfiguracionFormularioWeb'
import ConfiguracionWhatsappLink from './ConfiguracionWhatsappLink'

// Sección "Sitio web" de Configuración de Ventas (admin): todo lo que se instala
// en la web para que los leads entren solos y con su origen. Arriba el script
// (uno solo para las dos cosas: completa los campos ocultos del formulario y
// hace pasar los botones de WhatsApp por el link de seguimiento), después el
// formulario de contacto y los botones de WhatsApp. El link de seguimiento
// antes vivía en un modal de la pestaña WhatsApp.
export default function ConfiguracionSitioWeb() {
  const [status, setStatus] = useState(null) // { url, snippetUrl }
  const [error, setError] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    api.get('/ventas/lead-webhook').then(({ data }) => setStatus(data)).catch(() => setError(true))
  }, [])

  if (error) return <p className="text-sm text-red-600 dark:text-red-400">No se pudo cargar la configuración del sitio.</p>
  if (!status) return <p className="text-xs text-gray-400">Cargando…</p>

  const snippetTag = `<script src="${status.snippetUrl}" async></script>`

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(snippetTag)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* sin permiso de portapapeles: queda a la vista */ }
  }

  return (
    <div className="space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">Script de seguimiento</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
          Pegalo una vez en el sitio, antes de <code>&lt;/body&gt;</code> (en WordPress, con un plugin tipo "Insert Headers and Footers",
          o desde Google Tag Manager). Guarda los UTM, el gclid y de dónde vino la primera visita, y con eso completa los campos
          ocultos del formulario y hace que los botones de WhatsApp pasen por el link de seguimiento. No hace falta tocar los botones.
        </p>
        <CopyBox text={snippetTag} copied={copied} onCopy={copySnippet} />
        <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1.5">
          Para probarlo: abrí el sitio en incógnito con <code>?utm_source=test&amp;utm_medium=email</code> al final. Al tocar un botón
          de WhatsApp, el mensaje tiene que terminar en "(ref: …)"; un formulario enviado así entra con origen "Email".
        </p>
      </section>

      <section className="border-t border-gray-100 dark:border-gray-700 pt-5">
        <ConfiguracionFormularioWeb initialUrl={status.url || null} />
      </section>

      <section className="border-t border-gray-100 dark:border-gray-700 pt-5">
        <ConfiguracionWhatsappLink />
      </section>
    </div>
  )
}
