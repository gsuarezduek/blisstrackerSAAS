import { useState, useEffect, useCallback, useRef } from 'react'
import api from '../../api/client'

/**
 * Datos del calendario de contenido de un proyecto.
 *
 * Las mutaciones son optimistas y revierten ante error (mismo criterio que el
 * Pipeline de Ventas): la UI responde al instante y, si el backend rechaza, el
 * estado vuelve a como estaba y el error queda expuesto en `error`.
 *
 * @param {string|number} projectId
 * @param {object} filters — { from, to, status, network, ownerId, q }
 */
export function useContentPieces(projectId, filters = {}) {
  const [pieces,  setPieces]  = useState([])
  const [members, setMembers] = useState([])
  const [clientContacts, setClientContacts] = useState([]) // contactos del portal, para el selector de Responsable
  const [total,   setTotal]   = useState(0)
  const [loading, setLoading] = useState(false)
  const [error,   setError]   = useState(null)

  // Serializado para que el efecto no se dispare por identidad del objeto.
  const filterKey = JSON.stringify(filters)
  // Descarta respuestas de requests viejos que llegan tarde (cambio de proyecto
  // o de filtros mientras una request está en vuelo).
  const reqIdRef = useRef(0)

  const reload = useCallback(() => {
    if (!projectId) {
      setPieces([]); setMembers([]); setClientContacts([]); setTotal(0)
      return
    }
    const reqId = ++reqIdRef.current
    setLoading(true)
    setError(null)

    const params = {}
    for (const [k, v] of Object.entries(JSON.parse(filterKey))) {
      if (v !== '' && v != null) params[k] = v
    }

    api.get(`/contenido/projects/${projectId}/pieces`, { params })
      .then(r => {
        if (reqId !== reqIdRef.current) return
        setPieces(r.data.pieces ?? [])
        setMembers(r.data.members ?? [])
        setClientContacts(r.data.clientContacts ?? [])
        setTotal(r.data.total ?? 0)
      })
      .catch(err => {
        if (reqId !== reqIdRef.current) return
        setError(err.response?.data?.error || 'No se pudieron cargar las piezas')
      })
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false)
      })
  }, [projectId, filterKey])

  useEffect(() => { reload() }, [reload])

  const create = useCallback(async (payload) => {
    setError(null)
    try {
      const { data } = await api.post(`/contenido/projects/${projectId}/pieces`, payload)
      setPieces(prev => [data, ...prev])
      setTotal(t => t + 1)
      return data
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo crear la pieza')
      throw err
    }
  }, [projectId])

  const update = useCallback(async (id, patch) => {
    setError(null)
    let snapshot
    setPieces(prev => {
      snapshot = prev
      return prev.map(p => (p.id === id ? { ...p, ...patch } : p))
    })
    try {
      const { data } = await api.patch(`/contenido/projects/${projectId}/pieces/${id}`, patch)
      // La respuesta del servidor es autoritativa: trae statusLabel, scheduledDate
      // derivada y las marcas de tiempo que el optimismo local no puede calcular.
      setPieces(prev => prev.map(p => (p.id === id ? data : p)))
      return data
    } catch (err) {
      if (snapshot) setPieces(snapshot)
      setError(err.response?.data?.error || 'No se pudo guardar el cambio')
      throw err
    }
  }, [projectId])

  // Drag&drop de Kanban/Calendario: mueve a `status` en la posición `order`
  // (índice dentro de esa columna, sin contar la pieza movida). El optimismo
  // local solo aproxima el estado — el `order` real de TODA la columna lo
  // recalcula el backend, así que tras la respuesta se recarga la lista
  // completa para no quedar con posiciones stale en las piezas vecinas.
  const move = useCallback(async (id, { status, order }) => {
    setError(null)
    let snapshot
    setPieces(prev => {
      snapshot = prev
      return prev.map(p => (p.id === id ? { ...p, status } : p))
    })
    try {
      await api.patch(`/contenido/projects/${projectId}/pieces/${id}/position`, { status, order })
      reload()
    } catch (err) {
      if (snapshot) setPieces(snapshot)
      setError(err.response?.data?.error || 'No se pudo mover la pieza')
      throw err
    }
  }, [projectId, reload])

  // Cicla la prioridad compartida 0→1→2→3→0 (ver ContentStarButton). El
  // optimismo local solo aproxima el próximo nivel — el backend es quien valida
  // el tope de 3 destacadas por proyecto (409 si se supera, revierte el optimismo).
  const star = useCallback(async (id) => {
    setError(null)
    let snapshot
    setPieces(prev => {
      snapshot = prev
      return prev.map(p => (p.id === id ? { ...p, starred: ((p.starred || 0) + 1) % 4 } : p))
    })
    try {
      const { data } = await api.patch(`/contenido/projects/${projectId}/pieces/${id}/star`)
      setPieces(prev => prev.map(p => (p.id === id ? data : p)))
      return data
    } catch (err) {
      if (snapshot) setPieces(snapshot)
      setError(err.response?.data?.error || 'No se pudo destacar la pieza')
      throw err
    }
  }, [projectId])

  const remove = useCallback(async (id) => {
    setError(null)
    let snapshot
    setPieces(prev => {
      snapshot = prev
      return prev.filter(p => p.id !== id)
    })
    setTotal(t => Math.max(t - 1, 0))
    try {
      await api.delete(`/contenido/projects/${projectId}/pieces/${id}`)
    } catch (err) {
      if (snapshot) setPieces(snapshot)
      setTotal(t => t + 1)
      setError(err.response?.data?.error || 'No se pudo eliminar la pieza')
      throw err
    }
  }, [projectId])

  return { pieces, members, clientContacts, total, loading, error, setError, reload, create, update, move, star, remove }
}

/**
 * Historial (ContentStatusEvent) de una pieza puntual. Se carga bajo demanda
 * cuando se abre el tab "Historial" del modal de detalle — no vale la pena
 * traerlo junto con la lista general.
 */
export function useContentHistory(projectId, pieceId) {
  const [events,  setEvents]  = useState([])
  const [loading, setLoading] = useState(false)
  const [error,   setError]   = useState(null)

  const reload = useCallback(() => {
    if (!projectId || !pieceId) { setEvents([]); return }
    setLoading(true)
    setError(null)
    api.get(`/contenido/projects/${projectId}/pieces/${pieceId}/history`)
      .then(r => setEvents(r.data.events ?? []))
      .catch(err => setError(err.response?.data?.error || 'No se pudo cargar el historial'))
      .finally(() => setLoading(false))
  }, [projectId, pieceId])

  useEffect(() => { reload() }, [reload])

  return { events, loading, error, reload }
}

/**
 * Comentarios (internos + hilo con el cliente) de una pieza. Trae TODO el hilo
 * de una — el filtrado por `visibility` para separar "Comentarios" de "Feedback
 * del cliente" lo hace ContentCommentThread, no esta llamada. `refreshComments`
 * y `applyRemoteDelete` reconcilian eventos de socket (otro usuario comentó o
 * borró mientras el modal está abierto). El evento de un comentario nuevo trae
 * solo su id, así que `refreshComments` vuelve a pedir el hilo sin pasar por
 * `loading` (no parpadea) y conserva un envío propio que todavía no volvió.
 */
export function useContentComments(projectId, pieceId) {
  const [comments, setComments] = useState([])
  // A quién le llegaría por email una respuesta al cliente (lo calcula el
  // backend, lib/contentClientRecipients.js). Vacío = no se le puede responder.
  const [clientRecipients, setClientRecipients] = useState([])
  const [loading,  setLoading]  = useState(false)
  const [error,    setError]    = useState(null)

  const reload = useCallback(() => {
    if (!projectId || !pieceId) { setComments([]); setClientRecipients([]); return }
    setLoading(true)
    setError(null)
    api.get(`/contenido/projects/${projectId}/pieces/${pieceId}/comments`)
      .then(r => { setComments(r.data.comments ?? []); setClientRecipients(r.data.clientRecipients ?? []) })
      .catch(err => setError(err.response?.data?.error || 'No se pudieron cargar los comentarios'))
      .finally(() => setLoading(false))
  }, [projectId, pieceId])

  useEffect(() => { reload() }, [reload])

  const addComment = useCallback(async (body, visibility = 'internal') => {
    const { data } = await api.post(`/contenido/projects/${projectId}/pieces/${pieceId}/comments`, { body, visibility })
    setComments(prev => (prev.some(c => c.id === data.id) ? prev : [...prev, data]))
    return data
  }, [projectId, pieceId])

  const removeComment = useCallback(async (id) => {
    await api.delete(`/contenido/projects/${projectId}/pieces/${pieceId}/comments/${id}`)
    setComments(prev => prev.filter(c => c.id !== id))
  }, [projectId, pieceId])

  const refreshComments = useCallback(() => {
    if (!projectId || !pieceId) return
    api.get(`/contenido/projects/${projectId}/pieces/${pieceId}/comments`)
      .then(r => {
        const fresh = r.data.comments ?? []
        // Un mensaje nuevo del cliente puede cambiar a quién le llega la respuesta.
        setClientRecipients(r.data.clientRecipients ?? [])
        setComments(prev => {
          const ids = new Set(fresh.map(c => c.id))
          return [...fresh, ...prev.filter(c => !ids.has(c.id) && c.id > (fresh.at(-1)?.id ?? 0))]
        })
      })
      .catch(() => {})
  }, [projectId, pieceId])

  const applyRemoteDelete = useCallback((id) => {
    setComments(prev => prev.filter(c => c.id !== id))
  }, [])

  return { comments, clientRecipients, loading, error, reload, addComment, removeComment, refreshComments, applyRemoteDelete }
}

export default useContentPieces
