const prisma = require('../lib/prisma')
const { emitTo } = require('../lib/socket')
const { isFlagEnabledForWorkspace } = require('../lib/featureFlags')
const { isProjectModuleEnabled } = require('../lib/projectModules')
const { getProjectNotifyRecipients } = require('../lib/projectRecipients')
const {
  PORTAL_VISIBLE_STATUSES,
  CLIENT_APPROVE_FROM,
  CLIENT_APPROVE_TO,
  CLIENT_CHANGES_TO,
  statusMeta,
} = require('../lib/contentCatalog')
const { formatAsset } = require('./content/_shared')
const { SYSTEM_TYPES, postProjectSystemMessage } = require('../lib/chatSystemMessage')

const MAX_COMMENT = 2000
const MAX_COPY = 5000

function safeParseArr(str) {
  try { const v = JSON.parse(str); return Array.isArray(v) ? v : [] } catch { return [] }
}

// Campos del piece que viajan al portal — sin internalNotes, ownerId, taskId,
// order ni comentarios internos. Es un `select`, no un `include`: así ni
// siquiera se leen de la DB los campos que el formatter no debe exponer.
const PUBLIC_PIECE_SELECT = {
  id:                 true,
  title:              true,
  status:             true,
  types:              true,
  networks:           true,
  copy:               true,
  hashtags:           true,
  scheduledAt:        true,
  scheduledDate:      true,
  publishedAt:        true,
  publishedUrl:       true,
  assets:             { where: { status: 'ready' }, orderBy: { order: 'asc' } },
  createdBy:          { select: { name: true } },
  owner:              { select: { name: true } },
  submittedAt:        true,
  approvedAt:         true,
  approvedBy:         { select: { name: true } },
  changesRequestedAt: true,
  createdAt:          true,
  updatedAt:          true,
}

// Formatter PÚBLICO. Deliberadamente separado de formatPiece (content/_shared.js):
// nunca debe tocar internalNotes/ownerId/taskId/order ni comentarios internal.
function formatPiecePublic(p) {
  return {
    id:            p.id,
    title:         p.title,
    status:        p.status,
    statusLabel:   statusMeta(p.status)?.label ?? p.status,
    types:         safeParseArr(p.types),
    networks:      safeParseArr(p.networks),
    copy:          p.copy,
    hashtags:      p.hashtags,
    scheduledAt:   p.scheduledAt,
    scheduledDate: p.scheduledDate,
    publishedAt:   p.publishedAt,
    publishedUrl:  p.publishedUrl,
    assets:        p.assets ? p.assets.map(formatAsset) : [],
    assetsPurgedAt: p.assetsPurgedAt ?? null,
    createdBy:          p.createdBy ? { name: p.createdBy.name } : null,
    owner:              p.owner     ? { name: p.owner.name }     : null,
    submittedAt:        p.submittedAt,
    approvedAt:         p.approvedAt,
    approvedBy:         p.approvedBy ? { name: p.approvedBy.name || 'Cliente' } : null,
    changesRequestedAt: p.changesRequestedAt,
    canDecide:     CLIENT_APPROVE_FROM.includes(p.status),
    createdAt:     p.createdAt,
    updatedAt:     p.updatedAt,
  }
}

// Espejo de formatComment (contentComments.controller.js) para la audiencia
// pública: mismos campos, sin nada extra.
function formatCommentPublic(c) {
  return {
    id:   c.id,
    body: c.body,
    author: c.authorUser
      ? { name: c.authorUser.name, avatar: c.authorUser.avatar, isTeam: true }
      : { name: c.authorName || 'Vos', isTeam: false },
    createdAt: c.createdAt,
  }
}

/**
 * Guardas que ningún middleware da acá (las rutas públicas no pasan por
 * resolveWorkspace, así que requireFeatureFlag no aplica): el flag `contenido`
 * a mano (grant de SuperAdmin + opt-out del workspace), `Project.contenidoEnabled`
 * (el módulo prendido para ESTE proyecto, ver concepto "Marketing y Contenido por
 * proyecto") y `portal.contentEnabled`.
 * Devuelve { status, error } si hay que cortar, o null si puede seguir.
 */
async function assertContentAccess(portal) {
  if (!portal.contentEnabled) {
    return { status: 404, error: 'El módulo de Contenido no está habilitado para este proyecto' }
  }
  const [flag, workspace, project] = await Promise.all([
    prisma.featureFlag.findUnique({ where: { key: 'contenido' } }),
    prisma.workspace.findUnique({ where: { id: portal.workspaceId }, select: { disabledFeatureKeys: true } }),
    prisma.project.findUnique({ where: { id: portal.projectId }, select: { contenidoEnabled: true } }),
  ])
  const disabledKeys = JSON.parse(workspace?.disabledFeatureKeys || '[]')
  if (!isFlagEnabledForWorkspace(flag, portal.workspaceId, disabledKeys)) {
    return { status: 404, error: 'Este módulo no está habilitado' }
  }
  if (!isProjectModuleEnabled(project, 'contenido')) {
    return { status: 404, error: 'El módulo de Contenido no está habilitado para este proyecto' }
  }
  return null
}

/**
 * Avisa al equipo DEL PROYECTO (ProjectMember — no a los admins/owners del
 * resto del workspace, `includeAdmins:false`; solo notificación in-app, sin
 * email — los emails quedan reservados para avisos al cliente, no de vuelta
 * al equipo) que el cliente decidió sobre una pieza. Fire-and-forget total —
 * se llama con setImmediate después de responder; una aprobación ya
 * persistida no debe fallar por un aviso caído.
 */
async function notifyTeamOfDecision(portal, piece, contact, decision, comment) {
  try {
    const type = decision === 'approved' ? 'CONTENT_APPROVED' : 'CONTENT_CHANGES_REQUESTED'
    const who  = (contact.name && contact.name.trim()) ? contact.name.trim() : contact.email
    const verb = decision === 'approved' ? 'aprobó' : 'pidió cambios en'
    const preview = piece.title.length > 60 ? `${piece.title.slice(0, 57)}…` : piece.title
    // Autocontenido a propósito: el actor es un contacto del cliente, no un
    // User — Notification.actorId queda null, así que el texto no puede
    // apoyarse en `actor.name` como el resto de las notificaciones.
    const message = `${who} (cliente) ${verb} "${preview}"`

    const { userIds } = await getProjectNotifyRecipients(portal.projectId, portal.workspaceId, { includeAdmins: false })

    if (userIds.length > 0) {
      await prisma.notification.createMany({
        data: userIds.map(userId => ({
          userId, actorId: null, workspaceId: portal.workspaceId, projectId: portal.projectId,
          contentPieceId: piece.id, type, message,
        })),
      })
      for (const userId of userIds) {
        emitTo(`user:${userId}`, 'notification:new', { type, contentPieceId: piece.id })
      }
    }

    // Deja constancia en el chat del proyecto — reutiliza el mismo `message` que ya
    // arma la notificación, la única diferencia es el ícono y, si pidió cambios, el
    // comentario (siempre obligatorio en ese flujo, así que suele venir).
    const icon = decision === 'approved' ? '✅' : '✏️'
    const cleanComment = (comment || '').trim()
    const commentPart = cleanComment ? `: "${cleanComment.length > 140 ? `${cleanComment.slice(0, 137)}…` : cleanComment}"` : ''
    await postProjectSystemMessage(
      portal.projectId, portal.workspaceId,
      decision === 'approved' ? SYSTEM_TYPES.CONTENT_APPROVED : SYSTEM_TYPES.CONTENT_CHANGES_REQUESTED,
      `${icon} ${message}${commentPart}`
    )
  } catch {
    // best-effort — nunca debe tumbar nada, ya se respondió al cliente.
  }
}

/**
 * Avisa al equipo, solo con un mensaje en el chat del proyecto (sin Notification
 * ni email — a diferencia de aprobar/pedir cambios, editar el copy no mueve el
 * estado de la pieza, así que no amerita el mismo peso de aviso), cuando el
 * cliente edita el copy directamente desde el portal. Fire-and-forget, mismo
 * criterio best-effort que notifyTeamOfDecision.
 */
async function notifyTeamOfCopyEdit(portal, piece, contact) {
  try {
    const who = (contact.name && contact.name.trim()) ? contact.name.trim() : contact.email
    const preview = piece.title.length > 60 ? `${piece.title.slice(0, 57)}…` : piece.title
    await postProjectSystemMessage(
      portal.projectId, portal.workspaceId,
      SYSTEM_TYPES.CONTENT_COPY_EDITED,
      `📝 ${who} (cliente) editó el copy de "${preview}"`
    )
  } catch {
    // best-effort — nunca debe tumbar nada, ya se respondió al cliente.
  }
}

/**
 * Avisa al equipo (notificación in-app, sin email ni mensaje en el chat del
 * proyecto: es una conversación, no una decisión) que el cliente dejó un
 * mensaje suelto en el hilo de una pieza. Destinatarios: el equipo del
 * proyecto + quien sea responsable de la pieza + quien del equipo ya le
 * escribió al cliente en ese hilo — los últimos dos pueden no ser
 * ProjectMember y son justo los que esperan la respuesta. Best-effort.
 */
async function notifyTeamOfClientComment(portal, pieceId, contact, body) {
  try {
    const [piece, teamRepliers] = await Promise.all([
      prisma.contentPiece.findUnique({ where: { id: pieceId }, select: { id: true, title: true, ownerId: true } }),
      prisma.contentComment.findMany({
        where:    { pieceId, visibility: 'client', authorUserId: { not: null } },
        select:   { authorUserId: true },
        distinct: ['authorUserId'],
      }),
    ])
    if (!piece) return

    const { userIds } = await getProjectNotifyRecipients(portal.projectId, portal.workspaceId, {
      includeAdmins: false,
      extraUserIds:  [piece.ownerId, ...teamRepliers.map(r => r.authorUserId)],
    })
    if (userIds.length === 0) return

    const who = (contact.name && contact.name.trim()) ? contact.name.trim() : contact.email
    const preview = piece.title.length > 60 ? `${piece.title.slice(0, 57)}…` : piece.title
    const snippet = body.length > 140 ? `${body.slice(0, 137)}…` : body
    // Autocontenido: el actor es un contacto del cliente, no un User (actorId null).
    const message = `${who} (cliente) comentó en "${preview}": "${snippet}"`

    await prisma.notification.createMany({
      data: userIds.map(userId => ({
        userId, actorId: null, workspaceId: portal.workspaceId, projectId: portal.projectId,
        contentPieceId: piece.id, type: 'CONTENT_CLIENT_COMMENT', message,
      })),
    })
    for (const userId of userIds) {
      emitTo(`user:${userId}`, 'notification:new', { type: 'CONTENT_CLIENT_COMMENT', contentPieceId: piece.id })
    }
  } catch {
    // best-effort — el comentario ya se guardó y se respondió al cliente.
  }
}

// ─── Público: piezas del portal (requiere clientPortalAuth) ──────────────────

/**
 * GET /api/public/client-portal/:slug/content
 * TODAS las piezas del proyecto, en cualquier estado — el cliente ve el pipeline
 * completo (idea/producción/revisión interna incluidas) para estar al tanto del
 * avance, no solo lo que ya está para aprobar. `formatPiecePublic` sigue siendo
 * el único formatter acá (nunca internalNotes/designDetails/ownerId/taskId/order),
 * así que mostrar más estados no expone más datos por pieza, solo más piezas.
 */
async function listPortalPieces(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const pieces = await prisma.contentPiece.findMany({
      where:   { projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select:  PUBLIC_PIECE_SELECT,
      orderBy: { updatedAt: 'desc' },
    })

    res.json({ pieces: pieces.map(formatPiecePublic) })
  } catch (err) { next(err) }
}

/**
 * GET /api/public/client-portal/:slug/content/:pid
 * Detalle + hilo de comentarios `visibility:'client'` únicamente. Cualquier
 * pieza del proyecto (no solo las que estaban en `PORTAL_VISIBLE_STATUSES`),
 * mismo criterio que el listado de arriba.
 */
async function getPortalPiece(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const piece = await prisma.contentPiece.findFirst({
      where:  { id: Number(req.params.pid), projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select: PUBLIC_PIECE_SELECT,
    })
    if (!piece) return res.status(404).json({ error: 'Pieza no encontrada' })

    const comments = await prisma.contentComment.findMany({
      where:   { pieceId: piece.id, visibility: 'client' },
      include: { authorUser: { select: { id: true, name: true, avatar: true } } },
      orderBy: { createdAt: 'asc' },
    })

    res.json({ piece: formatPiecePublic(piece), comments: comments.map(formatCommentPublic) })
  } catch (err) { next(err) }
}

/**
 * POST /api/public/client-portal/:slug/content/:pid/approve
 * Body: { comment? }. Requiere req.clientPortalContact con canApprove.
 */
async function approvePiece(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const contact = req.clientPortalContact
    if (!contact) return res.status(403).json({ error: 'Iniciá sesión de nuevo para continuar', code: 'CONTACT_REQUIRED' })
    if (!contact.canApprove) return res.status(403).json({ error: 'Tu usuario no puede aprobar piezas' })

    const piece = await prisma.contentPiece.findFirst({
      where:  { id: Number(req.params.pid), projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select: { id: true, title: true, status: true },
    })
    if (!piece) return res.status(404).json({ error: 'Pieza no encontrada' })
    if (!CLIENT_APPROVE_FROM.includes(piece.status)) {
      return res.status(409).json({ error: 'Esta pieza ya no está esperando aprobación' })
    }

    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, MAX_COMMENT) : ''

    await prisma.contentPiece.update({
      where: { id: piece.id },
      data:  { status: CLIENT_APPROVE_TO, approvedAt: new Date(), approvedByContactId: contact.id },
    })

    await prisma.contentStatusEvent.create({
      data: {
        pieceId: piece.id, workspaceId: portal.workspaceId,
        action: 'approved', fromStatus: piece.status, toStatus: CLIENT_APPROVE_TO,
        actorContactId: contact.id, actorName: contact.name || contact.email,
        comment: comment || null,
      },
    })

    if (comment) {
      await prisma.contentComment.create({
        data: {
          pieceId: piece.id, workspaceId: portal.workspaceId, visibility: 'client',
          authorContactId: contact.id, authorName: contact.name || contact.email, body: comment,
        },
      })
    }

    setImmediate(() => notifyTeamOfDecision(portal, piece, contact, 'approved', comment))

    emitTo(`workspace:${portal.workspaceId}`, 'content:piece:updated', { projectId: portal.projectId, id: piece.id })

    const fresh = await prisma.contentPiece.findFirst({ where: { id: piece.id }, select: PUBLIC_PIECE_SELECT })
    res.json(formatPiecePublic(fresh))
  } catch (err) { next(err) }
}

/**
 * POST /api/public/client-portal/:slug/content/:pid/request-changes
 * Body: { comment } — obligatorio. Requiere req.clientPortalContact con canApprove.
 */
async function requestChanges(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const contact = req.clientPortalContact
    if (!contact) return res.status(403).json({ error: 'Iniciá sesión de nuevo para continuar', code: 'CONTACT_REQUIRED' })
    if (!contact.canApprove) return res.status(403).json({ error: 'Tu usuario no puede decidir sobre piezas' })

    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : ''
    if (!comment) return res.status(400).json({ error: 'Contanos qué cambios necesitás' })
    if (comment.length > MAX_COMMENT) return res.status(400).json({ error: 'El comentario es demasiado largo' })

    const piece = await prisma.contentPiece.findFirst({
      where:  { id: Number(req.params.pid), projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select: { id: true, title: true, status: true },
    })
    if (!piece) return res.status(404).json({ error: 'Pieza no encontrada' })
    if (!CLIENT_APPROVE_FROM.includes(piece.status)) {
      return res.status(409).json({ error: 'Esta pieza ya no está esperando aprobación' })
    }

    await prisma.contentPiece.update({
      where: { id: piece.id },
      data:  { status: CLIENT_CHANGES_TO, changesRequestedAt: new Date() },
    })

    await prisma.contentStatusEvent.create({
      data: {
        pieceId: piece.id, workspaceId: portal.workspaceId,
        action: 'changes_requested', fromStatus: piece.status, toStatus: CLIENT_CHANGES_TO,
        actorContactId: contact.id, actorName: contact.name || contact.email, comment,
      },
    })

    // El comentario queda también en el hilo visible — así el pedido no se
    // pierde en el log, el equipo lo ve donde ya mira los mensajes del cliente.
    await prisma.contentComment.create({
      data: {
        pieceId: piece.id, workspaceId: portal.workspaceId, visibility: 'client',
        authorContactId: contact.id, authorName: contact.name || contact.email, body: comment,
      },
    })

    setImmediate(() => notifyTeamOfDecision(portal, piece, contact, 'changes', comment))

    emitTo(`workspace:${portal.workspaceId}`, 'content:piece:updated', { projectId: portal.projectId, id: piece.id })

    const fresh = await prisma.contentPiece.findFirst({ where: { id: piece.id }, select: PUBLIC_PIECE_SELECT })
    res.json(formatPiecePublic(fresh))
  } catch (err) { next(err) }
}

/**
 * POST /api/public/client-portal/:slug/content/:pid/comments
 * Body: { body } — mensaje suelto del cliente en el hilo (fuera de aprobar/pedir
 * cambios). Sin @menciones ni email: al equipo le llega una notificación in-app
 * (CONTENT_CLIENT_COMMENT, notifyTeamOfClientComment). Cualquier pieza del
 * proyecto, mismo criterio que el listado.
 */
async function addPortalComment(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const contact = req.clientPortalContact
    if (!contact) return res.status(403).json({ error: 'Iniciá sesión de nuevo para comentar', code: 'CONTACT_REQUIRED' })

    const piece = await prisma.contentPiece.findFirst({
      where:  { id: Number(req.params.pid), projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select: { id: true },
    })
    if (!piece) return res.status(404).json({ error: 'Pieza no encontrada' })

    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : ''
    if (!body) return res.status(400).json({ error: 'El comentario no puede estar vacío' })
    if (body.length > MAX_COMMENT) return res.status(400).json({ error: `El comentario no puede superar los ${MAX_COMMENT} caracteres` })

    const comment = await prisma.contentComment.create({
      data: {
        pieceId: piece.id, workspaceId: portal.workspaceId, visibility: 'client',
        authorContactId: contact.id, authorName: contact.name || contact.email, body,
      },
      include: { authorUser: { select: { id: true, name: true, avatar: true } } },
    })

    const formatted = formatCommentPublic(comment)
    emitTo(`workspace:${portal.workspaceId}`, 'content:comment:new', { projectId: portal.projectId, pieceId: piece.id, id: comment.id })
    setImmediate(() => notifyTeamOfClientComment(portal, piece.id, contact, body))

    res.status(201).json(formatted)
  } catch (err) { next(err) }
}

/**
 * PATCH /api/public/client-portal/:slug/content/:pid/copy
 * Body: { copy }. Abierto a cualquier contacto activo — mismo nivel de confianza
 * que comentar (NO requiere canApprove): a diferencia de aprobar/pedir cambios,
 * editar el copy no mueve el estado de la pieza, es feedback directo sobre el
 * texto, igual de reversible que un comentario. Bloqueado en estados terminales
 * (publicado/archivado), igual que el equipo no puede tocar una pieza ya publicada.
 * Deja rastro en ContentStatusEvent (con el copy anterior en `comment`, para
 * poder recuperarlo desde Historial) y un mensaje en el chat del proyecto.
 */
async function updatePortalCopy(req, res, next) {
  try {
    const portal = req.clientPortal
    const guard = await assertContentAccess(portal)
    if (guard) return res.status(guard.status).json({ error: guard.error })

    const contact = req.clientPortalContact
    if (!contact) return res.status(403).json({ error: 'Iniciá sesión de nuevo para continuar', code: 'CONTACT_REQUIRED' })

    const piece = await prisma.contentPiece.findFirst({
      where:  { id: Number(req.params.pid), projectId: portal.projectId, workspaceId: portal.workspaceId, deletedAt: null },
      select: { id: true, title: true, status: true, copy: true },
    })
    if (!piece) return res.status(404).json({ error: 'Pieza no encontrada' })
    if (statusMeta(piece.status)?.isTerminal) {
      return res.status(409).json({ error: 'Esta pieza ya está publicada y no se puede editar' })
    }

    if (typeof req.body?.copy !== 'string') return res.status(400).json({ error: 'copy es requerido' })
    const copy = req.body.copy.trim().slice(0, MAX_COPY)
    const previous = piece.copy || ''

    if (copy !== previous) {
      await prisma.contentPiece.update({ where: { id: piece.id }, data: { copy: copy || null } })

      await prisma.contentStatusEvent.create({
        data: {
          pieceId: piece.id, workspaceId: portal.workspaceId,
          action: 'copy_edited',
          actorContactId: contact.id, actorName: contact.name || contact.email,
          comment: previous ? `Copy anterior:\n${previous}` : null,
        },
      })

      setImmediate(() => notifyTeamOfCopyEdit(portal, piece, contact))

      emitTo(`workspace:${portal.workspaceId}`, 'content:piece:updated', { projectId: portal.projectId, id: piece.id })
    }

    const fresh = await prisma.contentPiece.findFirst({ where: { id: piece.id }, select: PUBLIC_PIECE_SELECT })
    res.json(formatPiecePublic(fresh))
  } catch (err) { next(err) }
}

module.exports = {
  listPortalPieces,
  getPortalPiece,
  approvePiece,
  requestChanges,
  addPortalComment,
  updatePortalCopy,
  // exportado para el test de fuga y para getPortalData (F7.5)
  formatPiecePublic,
  PORTAL_VISIBLE_STATUSES,
}
