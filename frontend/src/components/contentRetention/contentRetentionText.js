import { fmtBytes } from '../../lib/fileIcons'

/** "1 de febrero" en la zona de Buenos Aires, la misma con la que el backend arma la fecha. */
export function fmtRetentionDate(date) {
  return new Date(date).toLocaleDateString('es-AR', {
    day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires',
  })
}

/**
 * Texto de confirmación de "Borrar ahora". Si quedan partes sin descargar lo dice:
 * no impide borrar (el admin puede no querer bajarlas), pero no lo deja pasar sin verlo.
 */
export function purgeConfirmMessage(project, dataYear) {
  const missing = project.parts.filter(p => !p.downloaded).length
  const base = `Se borran ${fmtBytes(project.bytes)} en ${project.files} archivo${project.files === 1 ? '' : 's'} de las piezas de ${dataYear} y anteriores (el de la pieza y su copia en la Nube). Las piezas y sus textos quedan. No se puede deshacer.`
  if (missing === 0) return base
  const which = project.parts.length === 1
    ? 'Todavía no descargaste el ZIP.'
    : `Todavía no descargaste ${missing} de las ${project.parts.length} partes del ZIP.`
  return `${which} ${base}`
}

/** Banner de /contenido: una línea con fecha y tamaño. */
export function bannerText(status) {
  return `El ${fmtRetentionDate(status.purgeAfter)} se borran ${fmtBytes(status.totals.bytes)} de archivos de piezas de ${status.dataYear} y anteriores.`
}
