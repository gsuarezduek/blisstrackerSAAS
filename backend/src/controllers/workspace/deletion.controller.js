const prisma = require('../../lib/prisma')
const { sendWorkspaceDeletionWarning, sendPlatformNotification, platformCard, escHtml } = require('../../services/email.service')
const { seedWorkspace, removeDemoProject } = require('../../services/workspaceSeed.service')
const { DEFAULT_TZ } = require('../../utils/dates')
const { releaseGoogleConnections, GOOGLE_INTEGRATION_TYPES } = require('../../services/googleRevoke.service')
const objectStorage = require('../../services/objectStorage.service')
const { purgeWorkspaceObjects } = require('../../services/storagePurge.service')
const stripe = require('../../lib/stripe')
const { isLiveSubscription } = require('../../lib/stripeSubscriptions')

/**
 * GET /api/workspaces/current/deletion-request
 * Devuelve la solicitud de eliminación activa (si existe).
 */
async function getDeletionRequest(req, res, next) {
  try {
    const req_ = await prisma.workspaceDeletionRequest.findUnique({
      where: { workspaceId: req.workspace.id },
      include: {
        requestedBy: { select: { name: true } },
        cancelledBy: { select: { name: true } },
      },
    })
    res.json(req_ ?? null)
  } catch (err) { next(err) }
}

/**
 * POST /api/workspaces/current/deletion-request
 * Programa la eliminación del workspace en 48 horas.
 * Solo owners.
 */
async function scheduleDeletion(req, res, next) {
  try {
    const workspace   = req.workspace
    const requesterId = req.user.userId

    // Solo el owner puede solicitar la eliminación
    const member = req.workspaceMember
    if (!member || member.role !== 'owner') {
      return res.status(403).json({ error: 'Solo el owner puede eliminar el workspace' })
    }

    // Si ya hay una solicitud activa (no cancelada) del owner, rechazar. Una marca de
    // borrado por inactividad no frena: el pedido del owner (48 h) la reemplaza.
    const existing = await prisma.workspaceDeletionRequest.findUnique({
      where: { workspaceId: workspace.id },
    })
    if (existing && !existing.cancelledAt && existing.reason !== 'inactivity') {
      return res.status(409).json({ error: 'Ya hay una solicitud de eliminación activa' })
    }

    const scheduledAt = new Date(Date.now() + 48 * 60 * 60 * 1000)

    // Upsert: si había una cancelada, la reemplazamos
    const data = {
      reason: 'owner', requestedById: requesterId, requestedAt: new Date(), scheduledAt,
      cancelledAt: null, cancelledById: null, reminder7SentAt: null, reminder1SentAt: null,
    }
    await prisma.workspaceDeletionRequest.upsert({
      where: { workspaceId: workspace.id },
      create: { workspaceId: workspace.id, ...data },
      update: data,
    })
    const deletionReq = await prisma.workspaceDeletionRequest.findUnique({
      where: { workspaceId: workspace.id },
      include: {
        requestedBy: { select: { name: true } },
        cancelledBy: { select: { name: true } },
      },
    })

    // Obtener todos los admins/owners activos del workspace
    const admins = await prisma.workspaceMember.findMany({
      where: { workspaceId: workspace.id, active: true, role: { in: ['owner', 'admin'] } },
      include: { user: { select: { name: true, email: true } } },
    })

    const requester = admins.find(a => a.userId === requesterId)
    const requesterName = requester?.user.name ?? 'Un administrador'
    const domain = process.env.APP_DOMAIN || 'blisstracker.app'
    const cancelUrl = `https://${workspace.slug}.${domain}/preferences`

    sendWorkspaceDeletionWarning(
      admins.map(a => a.user.email),
      workspace.name,
      requesterName,
      cancelUrl,
      scheduledAt,
      workspace.id,
    ).catch(err => console.error('[sendWorkspaceDeletionWarning]', err.message))

    // Aviso interno al equipo BlissTracker: posible churn / pérdida de datos.
    sendPlatformNotification('deletionRequest', {
      workspaceId: workspace.id,
      subject: `⚠️ Solicitud de borrado: ${workspace.name}`,
      bodyHtml: platformCard('⚠️ Solicitud de eliminación de workspace', [
        ['Workspace',  escHtml(workspace.name)],
        ['Slug',       `${workspace.slug}.${domain}`],
        ['Solicitó',   escHtml(requesterName)],
        ['Se elimina', new Date(scheduledAt).toLocaleString('es-AR', { timeZone: DEFAULT_TZ, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })],
      ], '#dc2626'),
    })

    res.status(201).json(deletionReq)
  } catch (err) { next(err) }
}

/**
 * DELETE /api/workspaces/current/deletion-request
 * Cancela la solicitud de eliminación. Cualquier admin puede cancelar.
 */
async function cancelDeletion(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const cancelById  = req.user.userId

    const existing = await prisma.workspaceDeletionRequest.findUnique({
      where: { workspaceId },
    })
    if (!existing || existing.cancelledAt) {
      return res.status(404).json({ error: 'No hay solicitud de eliminación activa' })
    }
    if (existing.scheduledAt < new Date()) {
      return res.status(410).json({ error: 'El plazo ya venció, no se puede cancelar' })
    }

    const updated = await prisma.workspaceDeletionRequest.update({
      where: { workspaceId },
      data: { cancelledAt: new Date(), cancelledById: cancelById },
    })
    res.json(updated)
  } catch (err) { next(err) }
}

async function releaseWorkspaceGoogleConnections(workspaceId) {
  const [integrations, calendars] = await Promise.all([
    prisma.projectIntegration.findMany({ where: { workspaceId, type: { in: GOOGLE_INTEGRATION_TYPES } }, select: { id: true } }),
    prisma.googleCalendarConnection.findMany({ where: { workspaceId }, select: { id: true } }),
  ])
  if (!integrations.length && !calendars.length) return
  const r = await releaseGoogleConnections({ integrationIds: integrations.map(i => i.id), calendarIds: calendars.map(c => c.id) })
  console.log(`[deletion] Workspace ${workspaceId}: ${integrations.length + calendars.length} conexiones de Google soltadas, ${r.revoked} cuentas revocadas en Google.`)
}

async function deleteWorkspaceImageObjects(workspaceId) {
  const rows = await prisma.socialImage.findMany({ where: { workspaceId, objectKey: { not: null } }, select: { objectKey: true } })
  if (rows.length) await objectStorage.deleteObjects(rows.map(r => r.objectKey))
}

function deletionError(message) {
  return Object.assign(new Error(message), { status: 502, isOperational: true })
}

/**
 * Cancela en Stripe las suscripciones vivas del workspace. Antes el borrado solo
 * eliminaba la fila local y Stripe seguía cobrando todos los meses a un workspace que
 * ya no existía. Decisión del dueño (dic 2026): se cancela al instante y sin reembolso
 * automático (un reembolso, si corresponde, se hace a mano en Stripe). El Customer no
 * se borra: conserva el historial de facturas. Si Stripe falla se lanza y el borrado no
 * empieza; el cron vuelve a intentar en la próxima corrida.
 */
async function cancelStripeSubscriptions(workspaceId) {
  const [ws, local] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { stripeCustomerId: true } }),
    prisma.subscription.findUnique({ where: { workspaceId }, select: { stripeSubId: true } }),
  ])
  if (!ws?.stripeCustomerId && !local?.stripeSubId) return 0
  if (!stripe) {
    throw deletionError('El workspace tiene una cuenta de Stripe y Stripe no está configurado en este entorno: no se borró')
  }
  try {
    const ids = new Set()
    if (ws?.stripeCustomerId) {
      const { data } = await stripe.subscriptions.list({ customer: ws.stripeCustomerId, status: 'all', limit: 100 })
      data.filter(isLiveSubscription).forEach(s => ids.add(s.id))
    }
    // La guardada, por si quedó colgada de otro customer.
    if (local?.stripeSubId && !ids.has(local.stripeSubId)) {
      const sub = await stripe.subscriptions.retrieve(local.stripeSubId).catch(err => {
        if (err?.code === 'resource_missing') return null
        throw err
      })
      if (isLiveSubscription(sub)) ids.add(sub.id)
    }
    for (const id of ids) {
      await stripe.subscriptions.cancel(id, {
        invoice_now: false,
        prorate:     false,
        cancellation_details: { comment: `Workspace ${workspaceId} eliminado` },
      })
    }
    return ids.size
  } catch (err) {
    throw deletionError(`No se pudo cancelar la suscripción en Stripe (${err.message}): el workspace no se borró`)
  }
}

/**
 * Ejecuta la eliminación de un workspace y todos sus datos. Llamado desde el cron
 * job (solicitud de owner vencida a las 48hs) y desde SuperAdmin → Workspaces
 * (borrado inmediato por staff, sin owner ni espera — ver `deleteWorkspace` en
 * superadmin/workspaces.controller.js). El resto de las ~120 tablas workspace-scoped tienen
 * `onDelete: Cascade` a nivel de DB (ver migración `add_workspace_cascade_deletes`
 * y los modelos creados después con esa cláusula ya puesta) y se resuelven solas
 * con `prisma.workspace.delete()`; acá solo se manejan a mano las que son
 * RESTRICT/NO ACTION hacia Workspace (vacaciones, beneficios, pizarra de notas,
 * logs de IA/Apify, notificaciones, feedback, login history) y las de Project/
 * WorkDay que son RESTRICT hacia ellos (Task, ProjectMember, ProjectService).
 */
async function executeWorkspaceDeletion(workspaceId) {
  console.log(`[deletion] Eliminando workspace ${workspaceId}...`)

  // Primero Stripe: si no se puede cancelar el cobro, no se borra nada.
  const cancelled = await cancelStripeSubscriptions(workspaceId)
  if (cancelled) console.log(`[deletion] Workspace ${workspaceId}: ${cancelled} suscripción(es) de Stripe cancelada(s).`)

  // Conexiones de Google (integraciones de proyecto + Calendar de cada persona):
  // se sueltan antes del borrado para revocar en Google el acceso de las cuentas
  // que no sigan conectadas en OTRO workspace — todas las de este cuentan como
  // borradas a la vez. Best effort: nunca frena el borrado. Los datos importados
  // (snapshots de YouTube, copia de eventos, etc.) se van por cascade.
  await releaseWorkspaceGoogleConnections(workspaceId)
    .catch(err => console.error(`[deletion] No se pudieron soltar las conexiones de Google de ${workspaceId}:`, err.message))
  // Las imágenes copiadas (miniaturas de redes) caen por cascade en la base, pero
  // sus objetos en R2 no: se borran acá.
  await deleteWorkspaceImageObjects(workspaceId)
    .catch(err => console.error(`[deletion] No se pudieron borrar las imágenes de R2 de ${workspaceId}:`, err.message))

  // Obtener IDs de proyectos y workdays para borrar tasks
  const [projectIds, workdayIds] = await Promise.all([
    prisma.project.findMany({ where: { workspaceId }, select: { id: true } }).then(r => r.map(p => p.id)),
    prisma.workDay.findMany({ where: { workspaceId }, select: { id: true } }).then(r => r.map(w => w.id)),
  ])

  const taskIds = await prisma.task.findMany({
    where: { OR: [{ workDayId: { in: workdayIds } }, { projectId: { in: projectIds } }] },
    select: { id: true },
  }).then(r => r.map(t => t.id))

  await prisma.$transaction([
    // Nivel más profundo: sessions y comments de tasks
    prisma.taskSession.deleteMany({ where: { taskId: { in: taskIds } } }),
    prisma.taskComment.deleteMany({ where: { taskId: { in: taskIds } } }),
    // Notificaciones y feedbacks
    prisma.notification.deleteMany({ where: { workspaceId } }),
    prisma.feedback.deleteMany({ where: { workspaceId } }),
    // Licencias, beneficios y pizarra de notas (FK RESTRICT hacia Workspace sin esto)
    prisma.vacationRequest.deleteMany({ where: { workspaceId } }),
    prisma.vacationAdjustment.deleteMany({ where: { workspaceId } }),
    prisma.benefitBankRequest.deleteMany({ where: { workspaceId } }),
    prisma.benefitBankAdjustment.deleteMany({ where: { workspaceId } }),
    prisma.notesBoardNote.deleteMany({ where: { workspaceId } }),
    // AI logs
    prisma.aiTokenLog.deleteMany({ where: { workspaceId } }),
    prisma.apifyUsageLog.deleteMany({ where: { workspaceId } }),
    prisma.dailyInsight.deleteMany({ where: { workspaceId } }),
    prisma.userInsightMemory.deleteMany({ where: { workspaceId } }),
    // Login history
    prisma.userLogin.deleteMany({ where: { workspaceId } }),
    // Invitaciones
    prisma.workspaceInvitation.deleteMany({ where: { workspaceId } }),
  ])

  // Tasks (después de sus dependencias)
  await prisma.task.deleteMany({ where: { id: { in: taskIds } } })

  await prisma.$transaction([
    // Workdays y proyecto-level
    prisma.workDay.deleteMany({ where: { workspaceId } }),
    prisma.projectMember.deleteMany({ where: { projectId: { in: projectIds } } }),
    prisma.projectService.deleteMany({ where: { projectId: { in: projectIds } } }),
    prisma.projectLink.deleteMany({ where: { projectId: { in: projectIds } } }),
    prisma.project.deleteMany({ where: { workspaceId } }),
    // Roles y servicios
    prisma.roleExpectation.deleteMany({ where: { workspaceId } }),
    prisma.userRole.deleteMany({ where: { workspaceId } }),
    prisma.service.deleteMany({ where: { workspaceId } }),
    // Miembros y suscripción
    prisma.workspaceMember.deleteMany({ where: { workspaceId } }),
    prisma.subscription.deleteMany({ where: { workspaceId } }),
    // Solicitud de eliminación (ON DELETE CASCADE, pero por las dudas)
    prisma.workspaceDeletionRequest.deleteMany({ where: { workspaceId } }),
  ])

  // Finalmente el workspace
  await prisma.workspace.delete({ where: { id: workspaceId } })

  // Los archivos (Nube, Contenido, Chat, WhatsApp, Finanzas, Mailing) se fueron
  // de la base por cascade, pero no de R2. Se borran por prefijo y recién acá,
  // con el workspace ya borrado: nunca queda un workspace vivo apuntando a
  // objetos que ya no existen. Best effort: no frena el borrado.
  await purgeWorkspaceObjects(workspaceId)
    .then(({ deleted }) => console.log(`[deletion] Workspace ${workspaceId}: ${deleted} objetos de R2 borrados.`))
    .catch(err => console.error(`[deletion] No se pudieron borrar los archivos de R2 de ${workspaceId}:`, err.message))

  console.log(`[deletion] Workspace ${workspaceId} eliminado.`)
}

/**
 * DELETE /api/workspaces/current/demo-project
 * Elimina el proyecto "Demo — Aprendé BlissTracker" + sus tareas.
 * Solo admin/owner. No regenera (Workspace.demoSeeded queda en true).
 */
async function deleteDemoProject(req, res, next) {
  try {
    if (!['admin', 'owner'].includes(req.workspaceMember?.role)) {
      return res.status(403).json({ error: 'Solo admin u owner pueden eliminar el proyecto demo' })
    }
    const result = await removeDemoProject(req.workspace.id)
    res.json(result)
  } catch (err) { next(err) }
}

/**
 * POST /api/workspaces/current/demo-project
 * Crea el proyecto "Demo — Aprendé BlissTracker" + sus 8 tareas de ejemplo, a pedido
 * (ya no se genera solo al registrarse — ver wizard de onboarding, fase "demo"). Usa
 * el mismo `seedWorkspace` idempotente que corría automático antes: si el workspace
 * ya tiene `demoSeeded = true` (lo haya cargado antes, o lo haya borrado), no hace nada.
 */
async function createDemoProject(req, res, next) {
  try {
    const result = await seedWorkspace(req.workspace.id, req.user.userId)
    res.json({ ok: true, seeded: !!result })
  } catch (err) { next(err) }
}

module.exports = {
  getDeletionRequest, scheduleDeletion, cancelDeletion, executeWorkspaceDeletion, cancelStripeSubscriptions,
  createDemoProject,
  deleteDemoProject,
}
