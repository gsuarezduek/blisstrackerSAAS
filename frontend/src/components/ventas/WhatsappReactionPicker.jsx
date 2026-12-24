import { useEffect, useRef, useState } from 'react'
import { Plus, Copy } from 'lucide-react'
import { Icon } from '../ui/Icon'
import EmojiPicker from '../chat/EmojiPicker'
import { WHATSAPP_QUICK_REACTIONS } from '../../lib/whatsappReactions'

// Selector de reacción de un mensaje de WhatsApp: la fila de seis de WhatsApp y
// un "+" que abre la grilla completa. El emoji que ya pusimos queda marcado, y
// tocarlo de nuevo lo saca. `placement` (arriba/abajo) y `align` los decide la
// lista según el lugar que hay en pantalla. `onCopy` existe solo en pantallas
// táctiles, donde mantener apretado el mensaje abre esto en vez de seleccionar
// el texto.
export default function WhatsappReactionPicker({ current, onSelect, onCopy, onClose, placement = 'above', align = 'left' }) {
  const ref = useRef(null)
  const [full, setFull] = useState(false)

  useEffect(() => {
    function handlePointer(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose()
    }
    function handleKey(e) { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('touchstart', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('touchstart', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  function pick(emoji) {
    onSelect(emoji === current ? '' : emoji)
    onClose()
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Reaccionar"
      className={`absolute z-20 ${placement === 'above' ? 'bottom-full mb-1' : 'top-full mt-1'} ${align === 'right' ? 'right-0' : 'left-0'}
        bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-2xl shadow-lg ${full ? 'w-72' : ''}`}
    >
      <div className="flex items-center gap-0.5 p-1">
        {WHATSAPP_QUICK_REACTIONS.map(emoji => (
          <button
            key={emoji}
            type="button"
            onClick={() => pick(emoji)}
            title={emoji === current ? 'Sacar la reacción' : undefined}
            className={`w-9 h-9 flex items-center justify-center text-xl leading-none rounded-full transition-colors ${
              emoji === current ? 'bg-primary-100 dark:bg-primary-900/50' : 'hover:bg-gray-100 dark:hover:bg-gray-700'
            }`}
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setFull(f => !f)}
          title="Más emojis"
          aria-label="Más emojis"
          className={`w-9 h-9 flex items-center justify-center rounded-full text-gray-500 dark:text-gray-400 transition-colors ${
            full ? 'bg-gray-100 dark:bg-gray-700' : 'hover:bg-gray-100 dark:hover:bg-gray-700'
          }`}
        >
          <Icon as={Plus} size={18} />
        </button>
        {onCopy && (
          <button
            type="button"
            onClick={() => { onCopy(); onClose() }}
            title="Copiar texto"
            aria-label="Copiar texto"
            className="w-9 h-9 flex items-center justify-center rounded-full text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <Icon as={Copy} size={16} />
          </button>
        )}
      </div>
      {full && (
        <div className="border-t border-gray-100 dark:border-gray-700">
          <EmojiPicker onSelect={pick} />
        </div>
      )}
    </div>
  )
}
