// Lógica pura del listado de Proyectos (pages/Proyectos.jsx), aparte para testearla.
//
// `taskCounts` viene de GET /projects (`projects.controller.js` `list`): tareas abiertas
// por estado (PENDING, IN_PROGRESS, PAUSED, BLOCKED) + COMPLETED_WEEK (completadas desde
// el lunes). `lastActivityAt` = la última tarea CREADA en el proyecto.

// Una cuenta sin tareas nuevas hace más de esto se marca "sin movimiento".
export const STALE_DAYS = 14

const DAY_MS = 24 * 60 * 60 * 1000

// Abiertas = todo lo que todavía no se completó (pendientes + en curso + pausadas + bloqueadas).
export function openCount(counts) {
  const c = counts ?? {}
  return (c.PENDING ?? 0) + (c.IN_PROGRESS ?? 0) + (c.PAUSED ?? 0) + (c.BLOCKED ?? 0)
}

// Desglose para el tooltip de "abiertas": solo los estados que tienen algo.
export function openBreakdown(counts) {
  const c = counts ?? {}
  return [
    [c.IN_PROGRESS, 'en curso', 'en curso'],
    [c.PENDING, 'pendiente', 'pendientes'],
    [c.PAUSED, 'pausada', 'pausadas'],
    [c.BLOCKED, 'bloqueada', 'bloqueadas'],
  ].filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(' · ')
}

// Días calendario (locales) entre la fecha y hoy: "ayer" tiene que ser ayer aunque hayan
// pasado 10 horas.
function daysAgo(iso, now) {
  const a = new Date(iso); a.setHours(0, 0, 0, 0)
  const b = new Date(now); b.setHours(0, 0, 0, 0)
  return Math.round((b - a) / DAY_MS)
}

// "hoy" / "ayer" / "hace 3 días" / "hace 2 semanas" / "hace 3 meses", + si está quieta.
export function activityInfo(iso, now = Date.now()) {
  if (!iso) return { label: 'Sin tareas todavía', stale: false, none: true }
  const d = Math.max(0, daysAgo(iso, now))
  let label
  if (d === 0) label = 'hoy'
  else if (d === 1) label = 'ayer'
  else if (d < 14) label = `hace ${d} días`
  else if (d < 60) label = `hace ${Math.floor(d / 7)} semanas`
  else label = `hace ${Math.floor(d / 30)} meses`
  return { label, stale: d > STALE_DAYS, none: false }
}

export const SORT_CHOICES = [
  { key: 'name',      label: 'Nombre A–Z' },
  { key: 'name_desc', label: 'Nombre Z–A' },
  { key: 'recent',    label: 'Actividad reciente' },
  { key: 'stale',     label: 'Sin movimiento primero' },
  { key: 'active',    label: 'Más activos' },
  { key: 'blocked',   label: 'Bloqueadas primero' },
  { key: 'starred',   label: 'Destacados primero' },
  { key: 'newest',    label: 'Más nuevos' },
  { key: 'oldest',    label: 'Más antiguos' },
]
export const SORT_KEYS = SORT_CHOICES.map(s => s.key)

const ts = iso => (iso ? new Date(iso).getTime() : 0)

export function sortProjects(projects, sort) {
  const byName = (a, b) => a.name.localeCompare(b.name)
  return [...projects].sort((a, b) => {
    const ca = a.taskCounts ?? {}
    const cb = b.taskCounts ?? {}
    switch (sort) {
      case 'newest':
        return (ts(b.createdAt) - ts(a.createdAt)) || (b.id - a.id)
      case 'oldest':
        return (ts(a.createdAt) - ts(b.createdAt)) || (a.id - b.id)
      case 'recent':
        return (ts(b.lastActivityAt) - ts(a.lastActivityAt)) || byName(a, b)
      case 'stale': {
        // Los quietos primero (los que nunca tuvieron tareas, antes que nadie).
        return (ts(a.lastActivityAt) - ts(b.lastActivityAt)) || byName(a, b)
      }
      case 'active':
      case 'inactive': {
        const actA = (ca.COMPLETED_WEEK ?? 0) + (ca.IN_PROGRESS ?? 0)
        const actB = (cb.COMPLETED_WEEK ?? 0) + (cb.IN_PROGRESS ?? 0)
        const diff = sort === 'active' ? actB - actA : actA - actB
        return diff || byName(a, b)
      }
      case 'blocked':
        return ((cb.BLOCKED ?? 0) - (ca.BLOCKED ?? 0)) || byName(a, b)
      case 'starred':
        return (Number(!!b.starred) - Number(!!a.starred)) || byName(a, b)
      case 'name_desc':
        return b.name.localeCompare(a.name)
      default: // 'name'
        return byName(a, b)
    }
  })
}
