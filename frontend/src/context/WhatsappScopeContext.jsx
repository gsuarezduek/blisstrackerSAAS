import { createContext, useContext, useMemo } from 'react'

// Ámbito de WhatsApp de una pantalla (espejo de backend/src/lib/whatsappScope.js):
// Ventas (el número de la agencia, atado al CRM) o un proyecto (su número y su
// bot). Los componentes de components/ventas/Whatsapp* arman sus pedidos con
// `basePath` en vez de un '/whatsapp/...' escrito en duro, y esconden lo que es
// solo de Ventas (contactos, leads, atribución, automatizaciones) con `isSales`.
//
// Sin provider vale Ventas: Ventas → WhatsApp no necesita envolverse.

const SALES_SCOPE = Object.freeze({
  kind: 'sales',
  isSales: true,
  projectId: null,
  basePath: '/whatsapp',
  // En Ventas los permisos salen del usuario (isAdmin / isSales) como siempre.
  canConfigure: null,
  canManageNumber: null,
})

const WhatsappScopeContext = createContext(SALES_SCOPE)

/**
 * @param {object} props
 * @param {number} props.projectId
 * @param {boolean} props.canConfigure  equipo del proyecto o admin (GET .../access)
 */
export function ProjectWhatsappScope({ projectId, canConfigure = false, children }) {
  const value = useMemo(() => ({
    kind: 'project',
    isSales: false,
    projectId,
    basePath: `/whatsapp-proyectos/projects/${projectId}`,
    canConfigure,
    // Conectar y desconectar: el mismo criterio que configurar (backend:
    // requireProjectWrite en projectWhatsapp.routes.js).
    canManageNumber: canConfigure,
  }), [projectId, canConfigure])
  return <WhatsappScopeContext.Provider value={value}>{children}</WhatsappScopeContext.Provider>
}

export function useWhatsappScope() {
  return useContext(WhatsappScopeContext)
}
