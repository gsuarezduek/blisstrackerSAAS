import { Fragment } from 'react'

/**
 * La pestaña de Marketing vive mientras no cambie el proyecto (auditoría 6.7).
 *
 * Cada pestaña pide sus datos con el `projectId` que tenía al montarse. Si se
 * cambiaba de proyecto con un pedido en vuelo, la respuesta del proyecto
 * anterior podía llegar después de la del nuevo y pintarlo con datos ajenos (y
 * el estado interno —el análisis abierto, el filtro— seguía siendo del otro).
 * Con la `key` del proyecto, cambiarlo desmonta la pestaña y monta una nueva:
 * lo que llegue tarde cae en un componente desmontado y React lo descarta.
 */
export default function ProjectScoped({ projectId, children }) {
  return <Fragment key={projectId ?? 'sin-proyecto'}>{children}</Fragment>
}
