import { Plus, X } from 'lucide-react'
import { Icon } from '../ui/Icon'

// Conceptos de una factura: uno o más textareas. La factura sigue teniendo
// UN solo monto y UN solo campo `concept` (es lo que va como descripción del
// único renglón del comprobante ARCA): los conceptos se guardan unidos por un
// salto de línea y se muestran con `whitespace-pre-line`. Por eso no hay
// monto por concepto — eso sería pasar a renglones con importe propio.
export function joinConcepts(concepts) {
  return concepts.map(c => c.trim()).filter(Boolean).join('\n')
}

const textarea = 'w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 resize-y'

export default function InvoiceConceptsField({ concepts, onChange }) {
  function update(idx, value) { onChange(concepts.map((c, i) => (i === idx ? value : c))) }
  function remove(idx) { onChange(concepts.filter((_, i) => i !== idx)) }

  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">{concepts.length > 1 ? 'Conceptos' : 'Concepto'}</label>
      <div className="space-y-2">
        {concepts.map((c, idx) => (
          <div key={idx} className="relative">
            <textarea rows={2} className={`${textarea} ${concepts.length > 1 ? 'pr-8' : ''}`} value={c}
              aria-label={`Concepto ${idx + 1}`}
              onChange={e => update(idx, e.target.value)} />
            {concepts.length > 1 && (
              <button type="button" onClick={() => remove(idx)} aria-label={`Quitar concepto ${idx + 1}`}
                className="absolute top-2 right-2 text-gray-400 hover:text-red-500"><Icon as={X} size={14} /></button>
            )}
          </div>
        ))}
      </div>
      <button type="button" onClick={() => onChange([...concepts, ''])}
        className="mt-1.5 text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline">
        <Icon as={Plus} size={13} className="inline -mt-0.5 mr-0.5" />Agregar concepto
      </button>
    </div>
  )
}
