// Orden por columna de la tabla de leads del Dashboard de Ventas (click en el
// título). Client-side: la lista ya viene entera con los filtros aplicados.
// Lo vacío (sin responsable, sin valor, sin fecha…) queda siempre al final,
// en los dos sentidos. Empate: el más recientemente actualizado primero.
import { statusMeta } from './salesCatalog'

const time = d => (d ? new Date(d).getTime() : null)

// `firstDir`: el sentido del primer click (lo más útil arriba).
export const LEAD_COLUMNS = [
  { key: 'company',     label: 'Empresa / Oportunidad', type: 'text',   firstDir: 'asc',  get: l => l.company?.name || l.title || '' },
  { key: 'status',      label: 'Estado',                type: 'number', firstDir: 'asc',  get: l => statusMeta(l.status)?.order ?? null },
  { key: 'owner',       label: 'Responsable',           type: 'text',   firstDir: 'asc',  get: l => l.owner?.name || '' },
  { key: 'origin',      label: 'Origen',                type: 'text',   firstDir: 'asc',  get: (l, originLabel) => (l.origin ? originLabel(l.origin) : '') },
  { key: 'value',       label: 'Valor',                 type: 'number', firstDir: 'desc', get: l => (l.estimatedValue != null && l.estimatedValue !== '' ? Number(l.estimatedValue) : null), align: 'right' },
  { key: 'nextContact', label: 'Próx. contacto',        type: 'number', firstDir: 'asc',  get: l => time(l.nextContactAt) },
  { key: 'updated',     label: 'Actualización',         type: 'number', firstDir: 'desc', get: l => time(l.lastActivityAt) },
]

const byUpdatedDesc = (a, b) => (time(b.lastActivityAt) || 0) - (time(a.lastActivityAt) || 0)

/** Copia ordenada de `leads` según `sort` ({ key, dir }); sin sort, tal cual. */
export function sortLeadsByColumn(leads, sort, originLabel = k => k) {
  const column = sort && LEAD_COLUMNS.find(c => c.key === sort.key)
  if (!column) return leads
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...leads].sort((a, b) => {
    const va = column.get(a, originLabel)
    const vb = column.get(b, originLabel)
    const emptyA = va == null || va === ''
    const emptyB = vb == null || vb === ''
    if (emptyA !== emptyB) return emptyA ? 1 : -1
    if (emptyA) return byUpdatedDesc(a, b)
    const cmp = column.type === 'text'
      ? String(va).localeCompare(String(vb), 'es', { sensitivity: 'base', numeric: true })
      : va - vb
    return sign * cmp || byUpdatedDesc(a, b)
  })
}

/** Siguiente estado al hacer click en `column`: primero su sentido natural, después lo alterna. */
export function nextSort(prev, column) {
  return prev?.key === column.key
    ? { key: column.key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
    : { key: column.key, dir: column.firstDir }
}
