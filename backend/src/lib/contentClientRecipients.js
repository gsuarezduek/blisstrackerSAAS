const prisma = require('./prisma')

/**
 * A qué contactos del portal le avisamos por email cuando el equipo le responde
 * al cliente en el hilo de una pieza. Criterio único: lo usa la lectura del hilo
 * (para que la pantalla diga "lo va a ver María") y el envío
 * (services/contentClientReply.service.js), así lo que se muestra y lo que se
 * manda no pueden divergir.
 *
 * - Sin portal activo con Contenido prendido → nadie (el cliente no vería el mensaje).
 * - Los contactos activos que ya participaron de esa pieza: comentaron en el hilo
 *   del cliente o aprobaron / pidieron cambios (ContentStatusEvent).
 * - Si ninguno participó todavía → todos los contactos activos del portal.
 *
 * @returns {Promise<{ portal: object|null, contacts: Array<{id, email, name}> }>}
 */
async function resolveClientReplyRecipients(projectId, pieceId) {
  const portal = await prisma.projectClientPortal.findUnique({
    where:  { projectId },
    select: { id: true, slug: true, active: true, contentEnabled: true },
  })
  if (!portal || !portal.active || !portal.contentEnabled) return { portal: null, contacts: [] }

  const contacts = await prisma.clientPortalContact.findMany({
    where:   { portalId: portal.id, active: true },
    select:  { id: true, email: true, name: true },
    orderBy: { name: 'asc' },
  })
  if (contacts.length === 0) return { portal, contacts: [] }

  const [commenters, deciders] = await Promise.all([
    prisma.contentComment.findMany({
      where:    { pieceId, visibility: 'client', authorContactId: { not: null } },
      select:   { authorContactId: true },
      distinct: ['authorContactId'],
    }),
    prisma.contentStatusEvent.findMany({
      where:    { pieceId, actorContactId: { not: null } },
      select:   { actorContactId: true },
      distinct: ['actorContactId'],
    }),
  ])
  const participantIds = new Set([
    ...commenters.map(c => c.authorContactId),
    ...deciders.map(e => e.actorContactId),
  ])
  const engaged = contacts.filter(c => participantIds.has(c.id))

  return { portal, contacts: engaged.length > 0 ? engaged : contacts }
}

/** Nombre a mostrar de un contacto (el email si no cargaron nombre). */
const contactDisplayName = (c) => (c.name && c.name.trim()) ? c.name.trim() : c.email

module.exports = { resolveClientReplyRecipients, contactDisplayName }
