const prisma = require('../lib/prisma')
const { sendContentClientReplyEmail } = require('./email.service')
const { resolveClientReplyRecipients } = require('../lib/contentClientRecipients')
const { portalMagicUrl } = require('../lib/clientPortalMagicLink')

/**
 * Email al cliente cuando el equipo le responde en el hilo de una pieza de
 * Contenido (ContentComment visibility 'client' escrito por un User).
 *
 * No se manda al publicar el comentario sino desde un cron de cada minuto, para
 * juntar en UN email los mensajes que el equipo escribe seguidos: una pieza se
 * avisa cuando su último mensaje pendiente lleva QUIET_MS sin otro nuevo, o
 * cuando el primero ya esperó MAX_WAIT_MS (alguien escribiendo sin parar no
 * debe demorar el aviso para siempre).
 *
 * La cola es la propia tabla: `clientNotifiedAt = null` es "pendiente". Al no
 * depender de timers en memoria, un deploy en el medio no pierde avisos.
 * Una respuesta que se borra antes del envío simplemente no se manda.
 */
const QUIET_MS    = 3 * 60 * 1000
const MAX_WAIT_MS = 15 * 60 * 1000
const BATCH       = 500

const PENDING_WHERE = { visibility: 'client', authorUserId: { not: null }, clientNotifiedAt: null }

async function dispatchClientReplies(now = new Date()) {
  const pending = await prisma.contentComment.findMany({
    where:   PENDING_WHERE,
    select:  { id: true, pieceId: true, body: true, authorName: true, createdAt: true, authorUser: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
    take:    BATCH,
  })
  if (pending.length === 0) return { sent: 0 }

  const byPiece = new Map()
  for (const c of pending) {
    if (!byPiece.has(c.pieceId)) byPiece.set(c.pieceId, [])
    byPiece.get(c.pieceId).push(c)
  }

  let sent = 0
  for (const [pieceId, comments] of byPiece) {
    const oldest = comments[0].createdAt
    const newest = comments[comments.length - 1].createdAt
    const quiet  = now - newest >= QUIET_MS
    const stale  = now - oldest >= MAX_WAIT_MS
    if (!quiet && !stale) continue

    try {
      sent += await notifyPiece(pieceId, comments, now)
    } catch (err) {
      console.error(`[Contenido] No se pudo avisar al cliente de la pieza ${pieceId}:`, err.message)
    }
  }
  return { sent }
}

async function notifyPiece(pieceId, comments, now) {
  // Se marcan antes de mandar: preferimos perder un aviso (si el proceso muere
  // a mitad de camino) a mandarle dos veces el mismo mail al cliente. El
  // `clientNotifiedAt: null` del where hace que la marca sea un reclamo.
  const ids = comments.map(c => c.id)
  const claimed = await prisma.contentComment.updateMany({
    where: { id: { in: ids }, clientNotifiedAt: null },
    data:  { clientNotifiedAt: now },
  })
  if (claimed.count === 0) return 0

  const piece = await prisma.contentPiece.findUnique({
    where:  { id: pieceId },
    select: { id: true, title: true, projectId: true, workspaceId: true, deletedAt: true },
  })
  if (!piece || piece.deletedAt) return 0

  const { portal, contacts } = await resolveClientReplyRecipients(piece.projectId, piece.id)
  if (!portal || contacts.length === 0) return 0

  const [project, workspace] = await Promise.all([
    prisma.project.findUnique({ where: { id: piece.projectId }, select: { name: true } }),
    prisma.workspace.findUnique({ where: { id: piece.workspaceId }, select: { slug: true, name: true, companyName: true } }),
  ])
  if (!workspace) return 0

  const messages = comments.map(c => ({ author: c.authorUser?.name || c.authorName, body: c.body }))

  const results = await Promise.allSettled(contacts.map(async contact => {
    const portalUrl = portalMagicUrl({
      workspaceSlug: workspace.slug, portalSlug: portal.slug,
      portalId: portal.id, contactId: contact.id,
      params: { tab: 'contenido', piece: piece.id },
    })
    return sendContentClientReplyEmail(contact.email, {
      projectName:   project?.name || 'Proyecto',
      pieceTitle:    piece.title,
      messages,
      portalUrl,
      workspaceName: workspace.companyName || workspace.name,
    }, piece.workspaceId)
  }))
  return results.filter(r => r.status === 'fulfilled').length
}

module.exports = { dispatchClientReplies, QUIET_MS, MAX_WAIT_MS }
