import { useState, useEffect } from 'react'
import api from '../api/client'

// Roster de agentes del workspace (/agents, la ENTIDAD, ya enmascarada por shapeAgent).
// Lo usan las vistas que muestran un agente con datos que no vienen en su propia
// respuesta: hoy, si se puede compartir (`shareUrl`), en el equipo del proyecto — que
// sale de `includeDetails` y a propósito no lleva la URL (viaja en muchas respuestas y
// no tiene el enmascarado de shapeAgent).
//
// Cache a nivel módulo, como useMyAgents. Preferencias llama a invalidateAgentRoster()
// al cambiar lo que se comparte.
let cache = null
let cachePromise = null

export function invalidateAgentRoster() {
  cache = null
  cachePromise = null
}

export default function useAgentRoster() {
  const [agents, setAgents] = useState(cache || [])

  useEffect(() => {
    if (cache) { setAgents(cache); return }
    if (!cachePromise) {
      cachePromise = api.get('/agents').then(r => { cache = r.data; return cache })
        .catch(() => { cachePromise = null })
    }
    cachePromise.then(data => { if (data) setAgents(data) }).catch(() => {})
  }, [])

  return { agents, byId: new Map(agents.map(a => [a.id, a])) }
}
