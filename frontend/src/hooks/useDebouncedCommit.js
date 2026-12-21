import { useState, useEffect, useRef, useCallback } from 'react'

/**
 * Autoguardado de un input de texto libre: un PATCH cuando se deja de escribir,
 * no uno por tecla. Lo usan la ficha de la pieza de Contenido y la ficha SEO de
 * una nota del blog (Marketing → GEO / SEO → Contenido SEO → Inventario del blog).
 *
 * Que no se pierda nada (auditoría 6.5):
 * - **Cerrar no descarta:** si al desmontar (cerrar el modal, cambiar de pantalla)
 *   queda algo sin mandar, se manda en ese momento en vez de cancelarlo.
 * - **Un PATCH que falla no borra lo escrito:** el borrador solo se pisa con el
 *   valor que llega de afuera cuando no hay cambios propios sin guardar. Así,
 *   aunque la lista revierta el optimismo, el texto sigue en el campo y
 *   `status.retry()` lo vuelve a mandar.
 * - **Cerrar la pestaña con cambios sin guardar avisa** (`beforeunload`).
 *
 * `onCommit(draft)` puede devolver una promesa: si rechaza, el estado queda en
 * 'error'. Devuelve `[draft, setDraft, status]`, con `status.state` en
 * 'idle' | 'saving' | 'saved' | 'error' y `status.retry`.
 */
export default function useDebouncedCommit(value, onCommit, delay = 600) {
  const [draft, setDraft] = useState(value)
  const [state, setState] = useState('idle')
  const savedRef = useRef(value)      // lo último que sabemos guardado
  const draftRef = useRef(value)
  const onCommitRef = useRef(onCommit)
  const timerRef = useRef(null)
  const inFlightRef = useRef(undefined) // valor que se está mandando ahora
  const first = useRef(true)

  onCommitRef.current = onCommit
  draftRef.current = draft

  // Lo que llega de afuera (otro usuario, la respuesta del servidor) entra al campo
  // solo si no hay cambios propios pendientes.
  useEffect(() => {
    if (draftRef.current === savedRef.current) {
      savedRef.current = value
      setDraft(value)
    }
  }, [value])

  const commit = useCallback((v) => {
    clearTimeout(timerRef.current)
    timerRef.current = null
    if (v === savedRef.current) return
    setState('saving')
    inFlightRef.current = v
    let result
    try { result = onCommitRef.current(v) } catch (err) { result = Promise.reject(err) }
    Promise.resolve(result).then(
      () => {
        if (inFlightRef.current === v) inFlightRef.current = undefined
        savedRef.current = v
        // Si mientras guardaba siguió escribiendo, el próximo debounce se encarga.
        if (draftRef.current === v) setState('saved')
      },
      () => {
        if (inFlightRef.current === v) inFlightRef.current = undefined
        setState('error')
      },
    )
  }, [])

  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (draft === savedRef.current) return
    timerRef.current = setTimeout(() => commit(draft), delay)
    return () => clearTimeout(timerRef.current)
  }, [draft, delay, commit])

  // Al desmontar: mandar lo que quedó sin mandar.
  useEffect(() => () => {
    const pending = draftRef.current
    if (pending !== savedRef.current && pending !== inFlightRef.current) {
      clearTimeout(timerRef.current)
      try { Promise.resolve(onCommitRef.current(pending)).catch(() => {}) } catch { /* sin pantalla para mostrarlo */ }
    }
  }, [])

  // Cerrar la pestaña con algo sin guardar: el navegador pregunta.
  useEffect(() => {
    function onBeforeUnload(e) {
      if (draftRef.current === savedRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const retry = useCallback(() => commit(draftRef.current), [commit])

  return [draft, setDraft, { state, retry }]
}
