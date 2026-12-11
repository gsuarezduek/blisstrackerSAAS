// Cierre de modales por clic en el fondo: que solo cuente un clic de verdad en el fondo.
//
// Casi todos los modales de la app se arman igual: un `div` `fixed inset-0` (el fondo
// oscuro) con un `onClick` que cierra, y el panel como hijo. El problema: el navegador
// dispara `click` sobre el ancestro común del `mousedown` y el `mouseup`. Si alguien
// empieza a seleccionar texto adentro del panel y suelta el mouse sobre el fondo, el
// ancestro común ES el fondo, así que el `onClick` corre y el modal se cierra (perdiendo
// la selección). El chequeo `e.target === e.currentTarget` que tienen algunos no alcanza:
// en ese caso el target es justamente el fondo.
//
// En vez de tocar cada modal (son más de cien, sin componente compartido), este guard
// escucha en fase de captura sobre `document` —antes de que React reciba el evento en su
// raíz— y descarta el clic sobre un fondo si el gesto no empezó Y terminó en el fondo
// mismo. Un clic normal afuera del panel sigue cerrando como siempre.
//
// Qué cuenta como fondo: un elemento con las clases `fixed` e `inset-0`, o con el atributo
// `data-modal-backdrop` (para un fondo armado de otra forma).

const BACKDROP_SELECTOR = '.fixed.inset-0, [data-modal-backdrop]'

export function isBackdrop(el) {
  return typeof Element !== 'undefined' && el instanceof Element && el.matches(BACKDROP_SELECTOR)
}

export function installBackdropClickGuard(doc = document) {
  let downTarget = null
  let upTarget   = null

  const onMouseDown = e => { downTarget = e.target; upTarget = null }
  const onMouseUp   = e => { upTarget = e.target }
  const onClick     = e => {
    const down = downTarget
    const up   = upTarget
    downTarget = upTarget = null

    if (!isBackdrop(e.target)) return
    // Sin mousedown/mouseup registrados (clic sintético, eventos de mouse suprimidos por
    // algún preventDefault en touch): no sabemos de dónde vino, dejamos pasar.
    if (!down || !up) return
    if (down === e.target && up === e.target) return

    // El gesto empezó o terminó dentro del panel: no es un clic en el fondo.
    e.stopPropagation()
  }

  doc.addEventListener('mousedown', onMouseDown, true)
  doc.addEventListener('mouseup',   onMouseUp,   true)
  doc.addEventListener('click',     onClick,     true)

  return () => {
    doc.removeEventListener('mousedown', onMouseDown, true)
    doc.removeEventListener('mouseup',   onMouseUp,   true)
    doc.removeEventListener('click',     onClick,     true)
  }
}
