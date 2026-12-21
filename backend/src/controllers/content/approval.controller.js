const prisma = require('../../lib/prisma')
const { sendContentApprovalRequestEmail } = require('../../services/email.service')
const { portalMagicUrl } = require('../../lib/clientPortalMagicLink')
const { resolveCtx } = require('./_shared')

// El link de "Revisar y aprobar" del email es personal y de acceso directo por
// 72h (lib/clientPortalMagicLink.js) — ver clientPortal.controller.js#magicLogin.

/**
 * POST /api/contenido/projects/:id/request-approval
 * Body: { pieceIds? } — sin pieceIds, avisa sobre TODAS las piezas en
 * 'aprobacion'. No cambia el estado de ninguna pieza (eso ya pasó al moverla
 * a esa columna): es puramente el disparador del email a los contactos del
 * portal que pueden aprobar (active && canApprove). Fire-and-forget — un
 * email caído no debe romper la respuesta (mismo criterio que submitReportFeedback).
 */
async function requestApproval(req, res, next) {
  try {
    const ctx = await resolveCtx(req, res, { write: true })
    if (!ctx) return
    const { workspaceId, projectId } = ctx

    const where = { projectId, workspaceId, status: 'aprobacion', deletedAt: null }
    const rawIds = Array.isArray(req.body?.pieceIds)
      ? req.body.pieceIds.map(Number).filter(n => Number.isInteger(n) && n > 0)
      : null
    if (rawIds && rawIds.length) where.id = { in: rawIds }

    const pieces = await prisma.contentPiece.findMany({
      where, select: { id: true, title: true }, orderBy: { updatedAt: 'desc' },
    })
    if (pieces.length === 0) {
      return res.status(400).json({ error: 'No hay piezas esperando aprobación para avisar' })
    }

    const portal = await prisma.projectClientPortal.findUnique({ where: { projectId } })
    if (!portal || !portal.active || !portal.contentEnabled) {
      return res.status(400).json({ error: 'Activá el portal y el módulo de Contenido antes de pedir aprobación' })
    }

    const contacts = await prisma.clientPortalContact.findMany({
      where:  { portalId: portal.id, active: true, canApprove: true },
      select: { id: true, email: true, name: true },
    })
    if (contacts.length === 0) {
      return res.status(400).json({ error: 'No hay contactos activos que puedan aprobar — agregá uno en la configuración del portal' })
    }

    const [project, workspace] = await Promise.all([
      prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true, name: true, companyName: true } }),
    ])

    setImmediate(() => {
      // async: un error armando la URL queda como rechazo de esa promesa, no como excepción suelta.
      Promise.allSettled(contacts.map(async contact => {
        const portalUrl = portalMagicUrl({
          workspaceSlug: workspace.slug, portalSlug: portal.slug,
          portalId: portal.id, contactId: contact.id, params: { tab: 'contenido' },
        })
        return sendContentApprovalRequestEmail(contact.email, {
          projectName:   project?.name || 'Proyecto',
          portalUrl,
          pieces,
          workspaceName: workspace?.companyName || workspace?.name,
        }, workspaceId)
      }))
    })

    res.json({
      sent: contacts.length,
      pieces: pieces.length,
      contacts: contacts.map(c => ({ name: c.name, email: c.email })),
    })
  } catch (err) { next(err) }
}

module.exports = {
  requestApproval,
}
