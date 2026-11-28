import { useState, useEffect, useCallback } from 'react'
import api from '../../api/client'
import { X } from 'lucide-react'
import { Icon } from '../ui/Icon'

// Plantillas de subtareas por proyecto (ChecklistTemplate). Dos consumidores:
//   - el detalle de la tarea (TaskChecklist con `withTemplates`): usar una plantilla en
//     una tarea ya creada y guardar su checklist como plantilla nueva;
//   - AddTaskModal: precargar el campo "Subtareas" al crear la tarea.
// Aplicar COPIA los pasos (ver schema.prisma): borrar o editar una plantilla no toca
// los checklists ya armados.

export function useChecklistTemplates(projectId, enabled = true) {
  const [templates, setTemplates] = useState([])
  const [loaded, setLoaded] = useState(false)

  const reload = useCallback(() => {
    if (!projectId) { setTemplates([]); setLoaded(true); return Promise.resolve() }
    return api.get(`/projects/${projectId}/checklist-templates`)
      .then(r => setTemplates(r.data?.templates ?? []))
      .catch(() => setTemplates([]))
      .finally(() => setLoaded(true))
  }, [projectId])

  useEffect(() => {
    setLoaded(false)
    if (enabled) reload()
  }, [enabled, reload])

  return { templates, setTemplates, loaded, reload }
}

const pasos = n => `${n} ${n === 1 ? 'paso' : 'pasos'}`

// Panel desplegable (inline, no un popover: vive adentro de modales con scroll y un
// absolute se recortaría contra el borde).
export function ChecklistTemplatePanel({ projectId, items, onApply, onClose }) {
  const { templates, setTemplates, loaded } = useChecklistTemplates(projectId)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [applyingId, setApplyingId] = useState(null)

  async function apply(t) {
    setApplyingId(t.id)
    try { await onApply(t) } finally { setApplyingId(null) }
  }

  async function save() {
    const value = name.trim()
    if (!value || saving) return
    setSaving(true)
    try {
      const { data } = await api.post(`/projects/${projectId}/checklist-templates`, {
        name: value, items: items.map(i => i.text),
      })
      setTemplates(prev => [...prev.filter(t => t.id !== data.id), data].sort((a, b) => a.name.localeCompare(b.name)))
      setName('')
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo guardar la plantilla')
    } finally { setSaving(false) }
  }

  async function remove(t) {
    if (!window.confirm(`¿Borrar la plantilla "${t.name}"? Las tareas que ya la usaron conservan sus subtareas.`)) return
    try {
      await api.delete(`/projects/${projectId}/checklist-templates/${t.id}`)
      setTemplates(prev => prev.filter(x => x.id !== t.id))
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo borrar la plantilla')
    }
  }

  return (
    <div data-testid="checklist-template-panel" className="mt-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 p-3 text-sm">
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium text-gray-700 dark:text-gray-300">Plantillas del proyecto</span>
        <button type="button" onClick={onClose} title="Cerrar" className="p-0.5 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">
          <Icon as={X} size={14} />
        </button>
      </div>

      {!loaded ? (
        <p className="text-xs text-gray-400">Cargando…</p>
      ) : templates.length === 0 ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Este proyecto no tiene plantillas todavía.{items.length > 0 ? ' Guardá estas subtareas para reusarlas en la próxima tarea.' : ' Armá el checklist de una tarea y guardalo desde acá.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {templates.map(t => (
            <li key={t.id} className="group/tpl flex items-center gap-2">
              <span className="flex-1 min-w-0 truncate text-gray-700 dark:text-gray-200" title={t.items.join('\n')}>
                {t.name} <span className="text-xs text-gray-400">· {pasos(t.items.length)}</span>
              </span>
              <button type="button" onClick={() => apply(t)} disabled={applyingId != null}
                className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline disabled:opacity-50">
                {applyingId === t.id ? 'Agregando…' : 'Usar'}
              </button>
              {t.canDelete && (
                <button type="button" onClick={() => remove(t)} title="Borrar plantilla"
                  className="p-0.5 text-gray-400 hover:text-red-600 opacity-0 group-hover/tpl:opacity-100 focus:opacity-100">
                  <Icon as={X} size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); save() } }}
            maxLength={80}
            placeholder={`Guardar estas ${items.length} subtareas como…`}
            className="flex-1 min-w-0 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-400"
          />
          <button type="button" onClick={save} disabled={!name.trim() || saving}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-primary-600 hover:bg-primary-700 text-white disabled:opacity-40">
            {saving ? '…' : 'Guardar'}
          </button>
        </div>
      )}
    </div>
  )
}
