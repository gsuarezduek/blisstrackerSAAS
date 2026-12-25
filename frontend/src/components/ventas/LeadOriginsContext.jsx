import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import api from '../../api/client'
import { LEAD_ORIGINS } from './salesCatalog'

// Catálogo de orígenes del workspace: el base (salesCatalog.js) + los propios
// (Workspace.salesCustomOrigins, Configuración → Orígenes). Lo provee
// pages/Ventas.jsx; fuera de ese provider (o mientras carga) queda el catálogo
// base, así ningún select queda vacío.
const BASE = LEAD_ORIGINS.map(o => ({ ...o, custom: false }))

const LeadOriginsContext = createContext({ origins: BASE, reload: () => {} })

export function LeadOriginsProvider({ enabled = true, children }) {
  const [origins, setOrigins] = useState(BASE)

  const reload = useCallback(async () => {
    try {
      const { data } = await api.get('/ventas/origins')
      if (Array.isArray(data) && data.length) setOrigins(data)
    } catch { /* queda el catálogo base */ }
  }, [])

  useEffect(() => { if (enabled) reload() }, [enabled, reload])

  const value = useMemo(() => ({ origins, reload, setOrigins }), [origins, reload])
  return <LeadOriginsContext.Provider value={value}>{children}</LeadOriginsContext.Provider>
}

/** { origins, originLabel(key), reload, setOrigins } */
export function useLeadOrigins() {
  const ctx = useContext(LeadOriginsContext)
  const originLabel = useCallback(
    key => ctx.origins.find(o => o.key === key)?.label || key || '—',
    [ctx.origins],
  )
  return { ...ctx, originLabel }
}
