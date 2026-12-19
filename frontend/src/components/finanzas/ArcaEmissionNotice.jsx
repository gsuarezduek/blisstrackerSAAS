// Avisos de useArcaEmission cuando se perdió la respuesta de la emisión. Ver ese hook.
export default function ArcaEmissionNotice({ phase, noun = 'la factura' }) {
  if (phase === 'verifying') {
    return (
      <div role="status" className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-900/40 rounded-xl p-3 text-xs text-amber-700 dark:text-amber-400">
        <p className="font-medium text-sm">Estado incierto: verificando</p>
        <p className="mt-1">Se cortó la comunicación antes de la respuesta. Estamos consultando si {noun} se emitió en ARCA. No cierres esta ventana.</p>
      </div>
    )
  }
  if (phase === 'notFound') {
    return (
      <div role="status" className="bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700 rounded-xl p-3 text-xs text-gray-600 dark:text-gray-300">
        No se llegó a emitir. Podés reintentar: no se duplica.
      </div>
    )
  }
  if (phase === 'unknown') {
    return (
      <div role="status" className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-900/40 rounded-xl p-3 text-xs text-amber-700 dark:text-amber-400">
        No pudimos verificar si {noun} se emitió (sin conexión). Reintentar es seguro: si ya se había emitido, vas a ver esa misma, no una nueva.
      </div>
    )
  }
  return null
}

export function emissionButtonLabel(phase, idle) {
  if (phase === 'sending') return 'Emitiendo…'
  if (phase === 'verifying') return 'Verificando…'
  if (phase === 'notFound' || phase === 'unknown') return 'Reintentar (no se duplica)'
  return idle
}
