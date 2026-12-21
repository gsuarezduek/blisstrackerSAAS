import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react'
import DOMPurify from 'dompurify'
import api from '../api/client'
import CollaborativeRichTextEditor from './CollaborativeRichTextEditor'
import ConfirmModal from './ConfirmModal'
import { Icon } from './ui/Icon'
import { fmtCreatedAt, createdAtTitle } from '../utils/format'
import { agentName } from '../hooks/useMyAgents'

import './situation-editor.css'

// Situación de la Cuenta: hojas que se acumulan. Se ve la hoja actual — la más nueva — y
// las anteriores de solo lectura con las flechas, en el mismo lugar.
//
// La hoja actual se escribe entre varios a la vez, como las notas de reunión: "Editar" abre
// el editor colaborativo (CollaborativeRichTextEditor, docKey "situation:<id>"), que guarda
// solo y muestra quién más la tiene abierta. "+ Nueva hoja" la crea vacía en el acto (el
// editor necesita la hoja creada para que se sumen los demás) y la anterior pasa a verse de
// solo lectura; si se aprieta "Listo" sin que nadie haya escrito, se borra y vuelve a
// mostrarse la anterior (una hoja vacía no tapa la situación vigente). Si se cerró la
// pestaña antes, el backend la limpia al listar.

function isBlank(html) {
  return !html || !html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
}

function whenLabel(iso) {
  const txt = fmtCreatedAt(iso)
  return txt === 'hoy' || txt === 'ayer' ? txt : `el ${txt}`
}

function byLabel(user, agent, declaredAgentName) {
  if (!user && !agent) return ''
  return ` por ${user?.name ?? 'alguien'}${agent ? ` (vía «${agentName(agent, declaredAgentName)}»)` : ''}`
}

function EntryMeta({ entry }) {
  const edited = new Date(entry.updatedAt) - new Date(entry.createdAt) > 60_000
  const viaAgent = entry.createdByAgent || (edited && entry.updatedByAgent)
  return (
    <span title={createdAtTitle(entry.createdAt)}>
      {viaAgent && <Icon as={Bot} size={12} className="inline mr-1 -mt-0.5" />}
      Creada {whenLabel(entry.createdAt)}{byLabel(entry.createdBy, entry.createdByAgent, entry.createdByAgentName)}
      {edited && <> · editada {whenLabel(entry.updatedAt)}{byLabel(entry.updatedBy, entry.updatedByAgent, entry.updatedByAgentName)}</>}
    </span>
  )
}

export default function ProjectSituation({ encodedProjectId }) {
  const base = `/projects/${encodedProjectId}/situation`
  const [entries, setEntries] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [editing, setEditing] = useState(false)
  const [viewIndex, setViewIndex] = useState(0) // 0 = hoja actual; >0 = anteriores, solo lectura
  const [creating, setCreating] = useState(false)
  const [actionError, setActionError] = useState('')
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  // Lo último que mostró el editor (con lo que escribieron todos): al apretar "Listo" el
  // servidor puede tardar un instante en guardar, así que la vista usa esto en vez de
  // esperar a que el listado lo traiga.
  const lastEditRef = useRef({ html: '', isEmpty: true })
  // Hoja que este usuario creó con "+ Nueva hoja" en esta edición: si queda vacía, se borra.
  const freshIdRef = useRef(null)

  const load = useCallback(async () => {
    const { data } = await api.get(base)
    setEntries(data.entries)
    setViewIndex(0)
    return data.entries
  }, [base])

  useEffect(() => {
    let cancelled = false
    setEntries(null)
    setLoadError(false)
    setEditing(false)
    api.get(base)
      .then(({ data }) => { if (!cancelled) { setEntries(data.entries); setViewIndex(0) } })
      .catch(() => { if (!cancelled) setLoadError(true) })
    return () => { cancelled = true }
  }, [base])

  const handleEditorChange = useCallback((html, isEmpty) => {
    lastEditRef.current = { html, isEmpty }
  }, [])

  function startEditing() {
    lastEditRef.current = { html: entries?.[0]?.content || '', isEmpty: isBlank(entries?.[0]?.content) }
    setActionError('')
    setViewIndex(0)
    setEditing(true)
  }

  async function startNewSheet() {
    setCreating(true)
    setActionError('')
    try {
      const { data, status } = await api.post(base, { content: '' })
      // 201 = la creó este pedido. Con 200 el backend devolvió una vacía que ya existía
      // (alguien más apretó "+ Nueva hoja" a la vez): esa no se borra al salir.
      freshIdRef.current = status === 201 ? data.id : null
      await load()
      startEditingFresh(data)
    } catch (err) {
      setActionError(err.response?.data?.error || 'No se pudo crear la hoja nueva.')
    } finally {
      setCreating(false)
    }
  }

  function startEditingFresh(entry) {
    lastEditRef.current = { html: entry.content || '', isEmpty: isBlank(entry.content) }
    setViewIndex(0)
    setEditing(true)
  }

  // "Listo": desmontar el editor cierra la conexión (el servidor guarda lo pendiente).
  // Una hoja nueva que quedó vacía se borra; después se recarga el listado por si otro
  // creó o borró hojas mientras tanto.
  async function finishEditing() {
    const edited = entries?.[0]
    const { html, isEmpty } = lastEditRef.current
    setEditing(false)
    if (edited && edited.id === freshIdRef.current && isEmpty) {
      try { await api.delete(`${base}/${edited.id}`) } catch { /* la limpia el listado */ }
    }
    freshIdRef.current = null
    try {
      const fresh = await load()
      if (edited && !isEmpty && fresh[0]?.id === edited.id) {
        setEntries(prev => prev.map((e, i) => (i === 0 ? { ...e, content: html } : e)))
      }
    } catch {
      setActionError('No se pudo actualizar la situación de la cuenta. Recargá la página.')
    }
  }

  // Borrar cualquier hoja (la actual o una anterior) vuelve a mostrar la que queda más nueva.
  async function confirmDelete() {
    setDeleting(true)
    setDeleteError('')
    try {
      await api.delete(`${base}/${toDelete.id}`)
      const rest = entries.filter(e => e.id !== toDelete.id).map((e, i) => ({ ...e, isCurrent: i === 0 }))
      setEntries(rest)
      setViewIndex(0)
      setToDelete(null)
    } catch (err) {
      setDeleteError(err.response?.data?.error || 'No se pudo borrar la hoja.')
    } finally {
      setDeleting(false)
    }
  }

  const isLatest = viewIndex === 0
  const viewed = entries?.[viewIndex]
  const current = entries?.[0]

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
      {loadError ? (
        <p className="text-sm text-red-500">No se pudo cargar la situación de la cuenta.</p>
      ) : entries === null ? (
        <p className="text-sm text-gray-400 dark:text-gray-500">Cargando…</p>
      ) : (
        <>
          <div className="flex items-center justify-between mb-1 gap-2">
            <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Situación de la Cuenta</p>
            {!editing && (
              <div className="flex items-center gap-3 flex-shrink-0">
                {entries.length > 1 && (
                  <div className="flex items-center gap-1 text-gray-400 dark:text-gray-500">
                    <button onClick={() => setViewIndex(viewIndex + 1)} disabled={viewIndex >= entries.length - 1}
                      title="Ver hoja anterior"
                      className="p-0.5 rounded hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:hover:text-gray-400 dark:disabled:hover:text-gray-500">
                      <Icon as={ChevronLeft} size={14} />
                    </button>
                    <span className="text-xs tabular-nums w-10 text-center">{viewIndex + 1}/{entries.length}</span>
                    <button onClick={() => setViewIndex(viewIndex - 1)} disabled={isLatest}
                      title="Ver hoja siguiente"
                      className="p-0.5 rounded hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:hover:text-gray-400 dark:disabled:hover:text-gray-500">
                      <Icon as={ChevronRight} size={14} />
                    </button>
                  </div>
                )}
                {isLatest && current && !isBlank(current.content) && (
                  <button onClick={startNewSheet} disabled={creating}
                    className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium disabled:opacity-50">
                    {creating ? 'Creando…' : '+ Nueva hoja'}
                  </button>
                )}
                {isLatest && (
                  <button onClick={current ? startEditing : startNewSheet} disabled={creating}
                    className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium disabled:opacity-50">
                    {!current ? '+ Agregar' : isBlank(current.content) ? 'Escribir' : 'Editar'}
                  </button>
                )}
              </div>
            )}
          </div>

          {editing && current ? (
            <div>
              <CollaborativeRichTextEditor
                key={`situation:${current.id}`}
                docKey={`situation:${current.id}`}
                fallbackContent={current.content || ''}
                minHeight={120}
                onChange={handleEditorChange}
              />
              <div className="flex items-center gap-3 mt-2">
                <button onClick={finishEditing}
                  className="text-sm px-3 py-1.5 bg-primary-600 hover:bg-primary-700 text-white rounded-lg font-medium transition-colors">
                  Listo
                </button>
                <span className="text-xs text-gray-400 dark:text-gray-500">
                  Se guarda solo. Quien la tenga abierta ve lo que escribís en el momento.
                </span>
              </div>
            </div>
          ) : !viewed || isBlank(viewed.content) ? (
            <p className="text-sm text-gray-400 dark:text-gray-500 italic">Sin información todavía.</p>
          ) : (
            <div
              className="situation-content text-sm text-gray-700 dark:text-gray-300"
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(viewed.content) }}
            />
          )}

          {actionError && <p className="text-xs text-red-500 mt-2">{actionError}</p>}

          {!editing && viewed && (
            <div className="flex items-center justify-between gap-2 mt-2 text-xs text-gray-400 dark:text-gray-500">
              <EntryMeta entry={viewed} />
              {viewed.canDelete && (
                <button onClick={() => setToDelete(viewed)} title="Borrar esta hoja"
                  className="p-1 hover:text-red-500 flex-shrink-0">
                  <Icon as={Trash2} size={14} />
                </button>
              )}
            </div>
          )}
        </>
      )}

      <ConfirmModal
        open={!!toDelete}
        title="Borrar hoja"
        message={deleteError || (isLatest
          ? 'Se borra la hoja actual y pasa a verse la anterior. No se puede deshacer.'
          : 'Se borra esta hoja. No se puede deshacer.')}
        loading={deleting}
        onConfirm={confirmDelete}
        onCancel={() => { setToDelete(null); setDeleteError('') }}
      />
    </div>
  )
}
