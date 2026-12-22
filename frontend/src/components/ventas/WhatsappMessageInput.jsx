import { useRef, useState } from 'react'
import WhatsappTemplateModal from './WhatsappTemplateModal'
import { Paperclip, Image as ImageIcon, X } from 'lucide-react'
import { Icon } from '../ui/Icon'

// En tablets y celulares un <input type="file"> sin `accept` abre el selector
// de medios del sistema (Fotos/Video o Cámara) y no deja llegar a los
// archivos: Android abre el explorador de archivos solo si el `accept` pide
// tipos que no son medios, e iOS muestra "Explorar" en ese mismo caso. Por eso
// en pantallas táctiles el clip pide documentos explícitamente y fotos/video
// van por un botón aparte. En la compu el clip sigue aceptando cualquier cosa.
const DOCUMENT_ACCEPT = [
  'application/*', 'text/*', 'audio/*',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods',
  '.txt', '.csv', '.rtf', '.zip', '.rar', '.mp3', '.m4a', '.ogg', '.opus',
].join(',')
const MEDIA_ACCEPT = 'image/*,video/*'

function hasTouchScreen() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(any-pointer: coarse)').matches
}

function fmtBytes(n) {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// A diferencia del chat interno, acá no hay @menciones/GIF/reply — es texto
// libre (u adjuntos, Fase 3) hacia un lead externo. `windowExpired`
// deshabilita el envío cuando pasaron más de 24hs desde el último mensaje del
// contacto — en ese estado, si el caller pasó `onReopen` (Fase 5), se ofrece
// reabrir con una plantilla aprobada en vez del input normal. Con un archivo
// elegido, el texto pasa a ser el caption (opcional).
export default function WhatsappMessageInput({ onSend, onSendMedia, onReopen, windowExpired }) {
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const [showReopen, setShowReopen] = useState(false)
  const textareaRef = useRef(null)
  const fileInputRef = useRef(null)
  const mediaInputRef = useRef(null)
  const [touch] = useState(hasTouchScreen)

  async function handleSend() {
    if (sending || windowExpired) return
    if (!file && !text.trim()) return
    setSending(true)
    setError(null)
    try {
      if (file) {
        await onSendMedia(file, text.trim())
        setFile(null)
      } else {
        await onSend(text.trim())
      }
      setText('')
    } catch (err) {
      // Antes esto fallaba en silencio (el usuario veía el mensaje "perdido"
      // sin ningún aviso) — ver el mensaje real del backend, que ya viene
      // formateado (ej. WHATSAPP_SEND_FAILED con el detalle de Chakra).
      setError(err.response?.data?.error || 'No se pudo enviar el mensaje')
    } finally {
      setSending(false)
      textareaRef.current?.focus()
    }
  }

  function handleFilePick(e) {
    const f = e.target.files?.[0]
    if (f) setFile(f)
    e.target.value = '' // permite re-elegir el mismo archivo después de sacarlo
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  if (windowExpired) {
    return (
      <div className="px-4 py-3 border-t border-gray-100 dark:border-gray-700 flex-shrink-0 bg-amber-50 dark:bg-amber-900/20">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Pasaron más de 24hs desde el último mensaje del contacto — WhatsApp ya no permite texto libre. Hace falta una plantilla aprobada para reabrir la conversación.
          </p>
          {onReopen && (
            <button
              onClick={() => setShowReopen(true)}
              className="shrink-0 text-xs px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
            >
              Reabrir
            </button>
          )}
        </div>
        {showReopen && (
          <WhatsappTemplateModal
            onClose={() => setShowReopen(false)}
            onSend={async (templateId, variables) => { await onReopen(templateId, variables); setShowReopen(false) }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="px-3 py-2.5 border-t border-gray-100 dark:border-gray-700 flex-shrink-0">
      {error && (
        <p className="text-xs text-red-600 dark:text-red-400 mb-1.5">{error}</p>
      )}
      {file && (
        <div className="flex items-center gap-2 mb-1.5 bg-gray-100 dark:bg-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-600 dark:text-gray-300">
          <span className="flex-1 truncate">{file.name} <span className="text-gray-400">({fmtBytes(file.size)})</span></span>
          <button onClick={() => setFile(null)} className="text-gray-400 hover:text-red-500 flex-shrink-0" title="Quitar archivo"><Icon as={X} size={16} /></button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={touch ? DOCUMENT_ACCEPT : undefined}
          onChange={handleFilePick}
          className="hidden"
          data-testid="wa-file-input"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending}
          className="w-9 h-9 flex-shrink-0 flex items-center justify-center rounded-full text-gray-400 hover:text-primary-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 transition-colors"
          title={touch ? 'Adjuntar documento' : 'Adjuntar archivo'}
          aria-label={touch ? 'Adjuntar documento' : 'Adjuntar archivo'}
        >
          <Icon as={Paperclip} size={16} />
        </button>
        {touch && (
          <>
            <input
              ref={mediaInputRef}
              type="file"
              accept={MEDIA_ACCEPT}
              onChange={handleFilePick}
              className="hidden"
              data-testid="wa-media-input"
            />
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              disabled={sending}
              className="w-9 h-9 flex-shrink-0 flex items-center justify-center rounded-full text-gray-400 hover:text-primary-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 transition-colors"
              title="Foto o video"
              aria-label="Foto o video"
            >
              <Icon as={ImageIcon} size={16} />
            </button>
          </>
        )}
        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={file ? 'Agregá un texto (opcional)…' : 'Escribí un mensaje…'}
          className="flex-1 text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-400 resize-none max-h-28"
        />
        <button
          onClick={handleSend}
          disabled={sending || (!file && !text.trim())}
          className="w-9 h-9 flex-shrink-0 flex items-center justify-center rounded-full bg-primary-600 hover:bg-primary-700 disabled:opacity-40 disabled:hover:bg-primary-600 text-white transition-colors"
          title="Enviar (Enter)"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 -ml-0.5">
            <path d="M3.105 3.105a.75.75 0 01.815-.157l14.5 6.25a.75.75 0 010 1.376l-14.5 6.25a.75.75 0 01-1.028-.917L4.606 10 2.892 4.023a.75.75 0 01.213-.918z" />
          </svg>
        </button>
      </div>
    </div>
  )
}
