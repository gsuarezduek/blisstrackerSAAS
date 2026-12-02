import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { Card } from '../../pages/project-detail/ui.jsx'

const STORAGE_PREFIX = 'finanzas-config-open:'

function readOpen(id, defaultOpen) {
  try {
    const v = localStorage.getItem(STORAGE_PREFIX + id)
    return v == null ? defaultOpen : v === '1'
  } catch { return defaultOpen }
}

// Tarjeta plegable de Configuración de Finanzas, para las secciones que se
// arman una vez y casi no se tocan (impuestos, emisores, historial). Plegada
// muestra el título y un resumen corto; el contenido NO se monta hasta abrirla
// (así el Historial no pide sus 300 registros si nadie lo mira). Si quedó
// abierta o cerrada se recuerda por navegador.
export default function CollapsibleCard({ id, title, summary, action, defaultOpen = false, children }) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen))

  function toggle() {
    setOpen(v => {
      try { localStorage.setItem(STORAGE_PREFIX + id, v ? '0' : '1') } catch { /* sin storage: no se recuerda */ }
      return !v
    })
  }

  return (
    <Card>
      <div className={`flex items-center justify-between gap-3 px-4 pt-4 ${open ? 'pb-2' : 'pb-4'}`}>
        <button type="button" onClick={toggle} aria-expanded={open}
          className="flex items-center gap-2 min-w-0 text-left group">
          <Icon as={ChevronDown} size={14} className={`text-gray-400 shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide group-hover:text-gray-700 dark:group-hover:text-gray-200">{title}</h3>
          {summary && <span className="text-xs text-gray-400 truncate">· {summary}</span>}
        </button>
        {action}
      </div>
      {open && children}
    </Card>
  )
}
