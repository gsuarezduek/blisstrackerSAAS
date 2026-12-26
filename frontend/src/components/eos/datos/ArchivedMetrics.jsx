import { useState } from 'react'
import { ArchiveRestore, ChevronDown, ChevronRight, X } from 'lucide-react'
import { Icon } from '../../ui/Icon'
import { AutoBadge } from './ScorecardNav'

// Métricas archivadas: fuera de Datos y del Histórico, con su historial intacto.
export default function ArchivedMetrics({ metrics, onRestore, onDelete }) {
  const [open, setOpen] = useState(false)
  if (!metrics.length) return null

  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-6 py-4">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-sm font-medium text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
      >
        <Icon as={open ? ChevronDown : ChevronRight} size={16} />
        Archivadas ({metrics.length})
      </button>

      {open && (
        <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-700">
          {metrics.map(m => (
            <li key={m.id} className="flex items-center justify-between gap-3 py-2">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm text-gray-700 dark:text-gray-300 truncate">{m.name}</span>
                {m.autoKey && <AutoBadge />}
                <span className="text-xs text-gray-400 dark:text-gray-500 shrink-0">
                  · {m.frequency === 'monthly' ? 'Mensual' : 'Semanal'}
                </span>
              </span>
              <span className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onRestore(m)}
                  aria-label={`Restaurar ${m.name}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/30 rounded-lg transition-colors"
                >
                  <Icon as={ArchiveRestore} size={14} /> Restaurar
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(m.id)}
                  title="Eliminar"
                  aria-label={`Eliminar ${m.name}`}
                  className="p-1 text-gray-400 hover:text-red-500 transition-colors"
                >
                  <Icon as={X} size={16} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
