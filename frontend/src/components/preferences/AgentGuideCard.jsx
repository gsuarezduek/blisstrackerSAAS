import { useState } from 'react'
import { X } from 'lucide-react'
import api from '../../api/client'
import { Icon } from '../ui/Icon'
import { renderWikiMarkdown } from '../docs/wikiMarkdown'

// "Qué les decimos a los agentes": muestra, tal cual, lo que reciben los agentes
// conectados por MCP — las instrucciones del handshake y la guía de `bliss_guide`
// (GET /api/mcp-tokens/guide, que la arma con el mismo código que se las sirve).
// Solo lectura: editarla o ajustarla por workspace queda para más adelante.

const MOMENTS = [
  {
    when: 'Al conectarse',
    what: 'Las instrucciones iniciales. El asistente las recibe solo, sin pedirlas, cada vez que abre una conversación con BlissTracker. Le piden leer la guía, presentarse y revisar sus novedades.',
  },
  {
    when: 'Al empezar a trabajar',
    what: 'La guía completa, que el agente lee cuando la pide (herramienta bliss_guide). Las instrucciones le piden leerla antes de su primera acción; también puede pedir una sola sección.',
  },
  {
    when: 'Mientras trabaja',
    what: 'Avisos cortos al final de la respuesta de cualquier herramienta: que registre en qué está trabajando si no tiene una tarea en curso (cada cuánto lo elegís en cada agente) y que tiene novedades sin leer.',
  },
]

const INSTRUCTIONS_KEY = 'instructions'

function GuideModal({ guide, onClose }) {
  const [active, setActive] = useState(INSTRUCTIONS_KEY)
  const items = [
    { key: INSTRUCTIONS_KEY, label: 'Al conectarse' },
    ...guide.sections.map(s => ({ key: s.key, label: s.label })),
  ]
  const text = active === INSTRUCTIONS_KEY
    ? guide.instructions
    : guide.sections.find(s => s.key === active)?.text || ''

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-label="Guía de los agentes"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b dark:border-gray-700">
          <div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">Guía de los agentes</h3>
            <p className="text-xs text-gray-400 dark:text-gray-500">
              El texto exacto que reciben. Es el mismo para todos los agentes y cambia cuando se actualiza BlissTracker.
            </p>
          </div>
          <button onClick={onClose} aria-label="Cerrar"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">
            <Icon as={X} size={16} />
          </button>
        </div>

        <div className="sm:hidden px-5 pt-3">
          <select value={active} onChange={e => setActive(e.target.value)} aria-label="Sección"
            className="w-full text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300">
            {items.map(i => <option key={i.key} value={i.key}>{i.label}</option>)}
          </select>
        </div>

        <div className="flex flex-1 min-h-0">
          <nav className="hidden sm:block w-56 shrink-0 border-r dark:border-gray-700 overflow-y-auto py-2">
            {items.map(i => (
              <button key={i.key} onClick={() => setActive(i.key)}
                className={`block w-full text-left text-sm px-4 py-1.5 transition-colors ${
                  active === i.key
                    ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300 font-medium'
                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700/50'
                }`}>
                {i.label}
              </button>
            ))}
          </nav>
          <div className="flex-1 overflow-y-auto px-5 py-4" data-testid="agent-guide-content">
            {active === INSTRUCTIONS_KEY && (
              <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">
                Esto lo recibe el asistente solo, apenas se conecta.
              </p>
            )}
            {renderWikiMarkdown(text)}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function AgentGuideCard() {
  const [guide, setGuide] = useState(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function openGuide() {
    setError('')
    if (guide) return setOpen(true)
    setLoading(true)
    try {
      const { data } = await api.get('/mcp-tokens/guide')
      setGuide(data)
      setOpen(true)
    } catch {
      setError('No se pudo cargar la guía. Probá de nuevo.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
      <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Qué les decimos a los agentes</h2>
      <p className="text-xs text-gray-400 dark:text-gray-500 mb-4 leading-relaxed">
        BlissTracker les explica a los agentes cómo trabajar: qué pueden hacer, qué tienen que confirmar antes y
        cómo cargar las tareas. Les llega en tres momentos:
      </p>
      <dl className="space-y-2 mb-4">
        {MOMENTS.map(m => (
          <div key={m.when} className="text-xs leading-relaxed">
            <dt className="inline font-semibold text-gray-700 dark:text-gray-300">{m.when}. </dt>
            <dd className="inline text-gray-500 dark:text-gray-400">{m.what}</dd>
          </div>
        ))}
      </dl>
      <button onClick={openGuide} disabled={loading}
        className="text-sm font-medium rounded-xl px-4 py-2 border border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 transition-colors">
        {loading ? 'Cargando…' : 'Ver la guía'}
      </button>
      {error && <p className="text-xs text-red-600 dark:text-red-400 mt-2">{error}</p>}
      {open && guide && <GuideModal guide={guide} onClose={() => setOpen(false)} />}
    </div>
  )
}
