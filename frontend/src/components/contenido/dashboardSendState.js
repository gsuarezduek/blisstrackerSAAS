// Qué mostrar en el modal de la pieza en lugar de (o como) "Enviar al dashboard".
// Una pieza acumula una tarea por cada tramo de trabajo (`piece.tasks`, la más
// reciente primero; `currentTask` = tasks[0]) — ver docs/claude/contenido.md.
//
// - 'sent':    la persona responsable YA tiene la tarea abierta → no hay nada que enviar,
//              se dice a quién y en qué estado está. Antes el botón seguía igual después de
//              enviar y cada clic creaba otra tarea (el backend ahora también lo frena).
// - 'working': otra persona la tiene EN CURSO → no se puede pasar (el backend da 409)
//              hasta que la pause o la complete.
// - 'button':  hay algo que enviar, con un texto que dice qué va a pasar.
const firstName = name => (name || '').split(' ')[0]

export const TASK_STATUS_TEXT = {
  PENDING:     'pendiente',
  IN_PROGRESS: 'trabajándola ahora',
  PAUSED:      'pausada',
  BLOCKED:     'bloqueada',
}

export function dashboardSendState(piece) {
  const owner = piece?.owner ?? null
  const cur = piece?.currentTask ?? null
  const open = !!cur && cur.status !== 'COMPLETED'

  if (open && owner && cur.user?.id === owner.id) {
    return { kind: 'sent', user: cur.user, status: cur.status }
  }
  if (cur?.status === 'IN_PROGRESS') {
    return { kind: 'working', user: cur.user }
  }
  if (!owner) {
    return {
      kind: 'button',
      label: 'Enviar al dashboard',
      disabled: true,
      title: piece?.ownerContact
        ? 'La responsable es una persona del cliente: no se le puede crear una tarea interna'
        : 'Asigná un responsable primero',
    }
  }
  if (open) {
    return {
      kind: 'button',
      label: `Pasársela a ${firstName(owner.name)}`,
      title: `Cierra la tarea de ${cur.user?.name ?? 'la persona anterior'} y le crea una nueva a ${owner.name}`,
    }
  }
  if (cur && cur.user?.id === owner.id) {
    return {
      kind: 'button',
      label: `Enviar de nuevo a ${firstName(owner.name)}`,
      title: 'Su tarea anterior de esta pieza ya está completada: le crea una nueva en el dashboard',
    }
  }
  return {
    kind: 'button',
    label: `Enviar al dashboard de ${firstName(owner.name)}`,
    title: 'Crea una tarea para el responsable en su dashboard',
  }
}
