import { useRef, useState } from 'react'
import api from '../../api/client'

// Emisión contra ARCA sin duplicados (factura y notas de crédito/débito).
//
// La clave de idempotencia se genera UNA vez, al abrir el modal, y viaja en cada
// intento: si la respuesta se pierde (corte, timeout, 5xx) y se vuelve a intentar, el
// backend devuelve el comprobante ya creado en vez de emitir otro. Antes la clave
// nacía en cada pedido y un reintento emitía una segunda factura real.
//
// Cuando no llega respuesta no se sabe si ARCA emitió: en vez de "No se pudo guardar"
// (que invitaba a reintentar a ciegas) se consulta por la clave hasta tener un resultado.
//
// phase: idle | sending | verifying | notFound (no se llegó a crear: reintentar es
// seguro) | unknown (no se pudo verificar: reintentar también es seguro, por la clave).

export function isUncertainError(err) {
  return !err?.response || err.response.status >= 500
}

const wait = (ms) => new Promise(r => setTimeout(r, ms))

export default function useArcaEmission({ pollMs = 3000, maxPolls = 10 } = {}) {
  const keyRef = useRef(null)
  if (!keyRef.current) keyRef.current = crypto.randomUUID()
  const [phase, setPhase] = useState('idle')

  async function verify() {
    setPhase('verifying')
    let last = null
    for (let i = 0; i < maxPolls; i++) {
      // Se espera antes de la primera consulta: el pedido original puede no haber
      // llegado todavía a crear la fila.
      await wait(pollMs)
      try {
        const { data } = await api.get(`/finanzas/invoices/by-key/${keyRef.current}`)
        last = data
        if (!data.inFlight) { setPhase('idle'); return { result: data } }
      } catch (err) {
        if (err.response?.status === 404) { setPhase('notFound'); return { notFound: true } }
        // Otro corte: se sigue intentando.
      }
    }
    // Sigue en vuelo después de todas las consultas: queda como pendiente de confirmar
    // con ARCA (la lista la muestra y se puede reconciliar).
    if (last) { setPhase('idle'); return { result: last } }
    setPhase('unknown')
    return { unknown: true }
  }

  /** @returns {{ result } | { error } | { notFound: true } | { unknown: true }} */
  async function emit(url, body) {
    setPhase('sending')
    try {
      const res = await api.post(url, { ...body, idempotencyKey: keyRef.current })
      setPhase('idle')
      return { result: res.data }
    } catch (err) {
      if (!isUncertainError(err)) {
        // Respuesta definitiva del backend (validación, emisor, etc.): no se creó nada.
        setPhase('idle')
        return { error: err.response?.data?.error || 'No se pudo emitir' }
      }
      return verify()
    }
  }

  const busy = phase === 'sending' || phase === 'verifying'
  return { emit, phase, busy, idempotencyKey: keyRef.current }
}
