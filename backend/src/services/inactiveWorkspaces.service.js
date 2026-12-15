/**
 * Borrado automático de workspaces por inactividad.
 *
 * Circuito:
 *   1. `runInactivitySweep` (cron diario) marca los workspaces sin ningún ingreso de
 *      ningún miembro en los últimos `inactivityDeletionDays` días: crea (o reabre) su
 *      `WorkspaceDeletionRequest` con `reason: 'inactivity'` y `scheduledAt` = ahora +
 *      `inactivityDeletionGraceDays`, y avisa por mail al owner y a los admins. En las
 *      corridas siguientes manda los avisos de "faltan 7 días" y "falta 1 día".
 *   2. Cualquier ingreso levanta la marca al instante (`cancelInactivityMark`, llamado
 *      desde el registro de logins de auth.controller.js).
 *   3. `executeDueDeletions` (cron cada 15 min, el mismo que ya ejecutaba los borrados
 *      que pide el owner) borra los vencidos. Para los de inactividad vuelve a verificar
 *      TODO justo antes (feature prendida, sin exención, sin ingresos desde la marca):
 *      es la última barrera antes de una acción irreversible, y no confía en que el
 *      hook del login haya corrido.
 *
 * "Inactivo desde" = lo más reciente entre: el último ingreso (UserLogin), la creación
 * del workspace (si nadie entró nunca) y la última vez que se levantó una marca de
 * inactividad (si SuperAdmin la quitó a mano sin que nadie entre, el reloj arranca de
 * nuevo desde ahí en vez de volver a marcarlo al otro día).
 *
 * Nunca se marcan: exentos de billing (bliss), los que tienen una suscripción de Stripe
 * viva (un cliente que paga y no entra sigue siendo cliente; además el borrado no
 * cancela la suscripción) y los excluidos a mano desde SuperAdmin.
 *
 * Freno por retención: el historial de UserLogin se purga a los
 * `loginHistoryRetentionDays`. Si eso es menor que el umbral de inactividad, un
 * workspace activo hace 40 días perdería el rastro de sus ingresos y parecería
 * inactivo desde su creación — así que el barrido no corre.
 */
const { isLiveSubscription } = require('../lib/stripeSubscriptions')
const prisma = require('../lib/prisma')
const { getSettings } = require('../lib/platformSettings')
const { workspaceUrl } = require('../lib/publicUrls')
const { DEFAULT_TZ } = require('../utils/dates')

const DAY_MS = 24 * 60 * 60 * 1000
// Holgura para que el aviso de "falta 1 día" salga en la corrida del día anterior
// aunque el cron arranque unos segundos más tarde que la hora en que se marcó.
const REMINDER_SLACK_MS = 2 * 60 * 60 * 1000
const REMINDERS = [
  { field: 'reminder7SentAt', days: 7, stage: 'reminder7' },
  { field: 'reminder1SentAt', days: 1, stage: 'reminder1' },
]

async function getInactivityConfig() {
  const s = await getSettings([
    'inactivityDeletionEnabled', 'inactivityDeletionDays', 'inactivityDeletionGraceDays', 'loginHistoryRetentionDays',
  ])
  return {
    enabled:       !!s.inactivityDeletionEnabled,
    days:          s.inactivityDeletionDays,
    graceDays:     s.inactivityDeletionGraceDays,
    retentionDays: s.loginHistoryRetentionDays,
    retentionOk:   s.loginHistoryRetentionDays >= s.inactivityDeletionDays,
  }
}

/** Por qué un workspace no entra nunca en el borrado por inactividad (o null). */
function exemptionReason(w) {
  if (w.billingExempt) return 'billing'
  if (w.inactivityDeletionExempt) return 'manual'
  // Paga = suscripción viva. Una que terminó ('cancelled', 'canceled', 'incomplete_expired')
  // deja al workspace en Gratis, sujeto a la regla de inactividad como cualquier otro.
  if (w.subscription?.stripeSubId && isLiveSubscription(w.subscription)) return 'paid'
  return null
}

/**
 * Estado de inactividad de UN workspace. Puro: lo comparten el barrido, la lista y el
 * detalle de SuperAdmin, así la vista previa muestra exactamente lo que el cron haría.
 * `workspace` necesita createdAt, billingExempt, inactivityDeletionExempt,
 * subscription { stripeSubId, status } y deletionRequest.
 */
function inactivityState({ workspace, lastLoginAt, days, now = new Date() }) {
  const req = workspace.deletionRequest
  const pending = req && !req.cancelledAt
    ? { reason: req.reason, scheduledAt: req.scheduledAt }
    : null
  const refs = [
    workspace.createdAt,
    lastLoginAt,
    req?.reason === 'inactivity' ? req.cancelledAt : null,
  ].filter(Boolean).map(d => new Date(d).getTime())
  const since = Math.max(...refs)
  const inactiveDays = Math.floor((now.getTime() - since) / DAY_MS)
  const exempt = exemptionReason(workspace)
  return {
    lastLoginAt: lastLoginAt ?? null,
    inactiveSince: new Date(since),
    inactiveDays,
    exempt,
    pending,
    eligible: !exempt && !pending && inactiveDays >= days,
  }
}

/** Último ingreso por workspace: { [workspaceId]: Date }. */
async function lastLoginByWorkspace() {
  const rows = await prisma.userLogin.groupBy({
    by:    ['workspaceId'],
    where: { workspaceId: { not: null } },
    _max:  { loginAt: true },
  })
  const map = {}
  for (const r of rows) map[r.workspaceId] = r._max.loginAt
  return map
}

// Lo que inactivityState necesita de cada workspace.
const STATE_SELECT = {
  createdAt: true,
  billingExempt: true,
  inactivityDeletionExempt: true,
  subscription: { select: { stripeSubId: true, status: true } },
  deletionRequest: true,
}

async function adminEmails(workspaceId) {
  const admins = await prisma.workspaceMember.findMany({
    where:   { workspaceId, active: true, role: { in: ['owner', 'admin'] } },
    select:  { user: { select: { email: true } } },
  })
  return admins.map(a => a.user.email).filter(Boolean)
}

async function notifyAdmins(w, { stage, scheduledAt, lastLoginAt }) {
  const { sendInactivityDeletionWarning } = require('./email.service')
  const emails = await adminEmails(w.id)
  if (!emails.length) return false
  await sendInactivityDeletionWarning({
    emails, workspaceName: w.name, workspaceUrl: workspaceUrl(w.slug),
    scheduledAt, lastLoginAt, stage, workspaceId: w.id,
  })
  return true
}

function fmtDate(d) {
  return d ? new Date(d).toLocaleDateString('es-AR', { timeZone: DEFAULT_TZ, day: 'numeric', month: 'short', year: 'numeric' }) : 'nunca'
}

async function cancelInactivityRequest(workspaceId, cancelledById = null, now = new Date()) {
  const r = await prisma.workspaceDeletionRequest.updateMany({
    where: { workspaceId, reason: 'inactivity', cancelledAt: null },
    data:  { cancelledAt: now, cancelledById },
  })
  return r.count
}

/**
 * Hook del login: cualquier ingreso levanta la marca de inactividad del workspace.
 * Best effort — si falla, `executeDueDeletions` igual ve el ingreso y no borra.
 */
function cancelInactivityMark(workspaceId, userId) {
  if (!workspaceId) return
  cancelInactivityRequest(workspaceId, userId ?? null)
    .then(n => { if (n) console.log(`[Inactivity] Workspace ${workspaceId}: marca levantada por un ingreso (user#${userId}).`) })
    .catch(err => console.error(`[Inactivity] No se pudo levantar la marca de ${workspaceId}:`, err.message))
}

/**
 * Barrido diario. Devuelve un resumen. `delayMs` separa los mails (Resend limita
 * la tasa de envío); los tests lo ponen en 0.
 */
async function runInactivitySweep({ now = new Date(), delayMs = 600 } = {}) {
  const cfg = await getInactivityConfig()
  if (!cfg.enabled) {
    // Apagado = no hay marcas vivas: se cancelan las pendientes para que no se
    // ejecuten de golpe si se vuelve a prender más adelante.
    const r = await prisma.workspaceDeletionRequest.updateMany({
      where: { reason: 'inactivity', cancelledAt: null },
      data:  { cancelledAt: now },
    })
    return { skipped: 'disabled', cancelled: r.count }
  }
  if (!cfg.retentionOk) {
    console.error(`[Inactivity] No corre: la retención de logins (${cfg.retentionDays} d) es menor que el umbral de inactividad (${cfg.days} d).`)
    return { skipped: 'retention' }
  }

  const sleep = () => (delayMs ? new Promise(r => setTimeout(r, delayMs)) : null)
  const [workspaces, lastLogins] = await Promise.all([
    prisma.workspace.findMany({ select: { id: true, name: true, slug: true, ...STATE_SELECT } }),
    lastLoginByWorkspace(),
  ])

  const marked = []
  let reminders = 0, unmarked = 0
  for (const w of workspaces) {
    const lastLoginAt = lastLogins[w.id] ?? null
    const state = inactivityState({ workspace: w, lastLoginAt, days: cfg.days, now })
    try {
      if (state.eligible) {
        const scheduledAt = new Date(now.getTime() + cfg.graceDays * DAY_MS)
        // Si la gracia es tan corta que ya entra en la ventana de un recordatorio,
        // el primer aviso lo cubre: no mandar dos mails el mismo día.
        const reminderFields = Object.fromEntries(REMINDERS.map(r => [r.field, cfg.graceDays <= r.days ? now : null]))
        const data = { reason: 'inactivity', requestedById: null, requestedAt: now, scheduledAt, cancelledAt: null, cancelledById: null, ...reminderFields }
        await prisma.workspaceDeletionRequest.upsert({
          where:  { workspaceId: w.id },
          create: { workspaceId: w.id, ...data },
          update: data,
        })
        marked.push({ w, state, scheduledAt })
        await notifyAdmins(w, { stage: 'marked', scheduledAt, lastLoginAt })
          .catch(err => console.error(`[Inactivity] Aviso de marca a ${w.slug}:`, err.message))
        await sleep()
        continue
      }

      const req = w.deletionRequest
      if (state.pending?.reason !== 'inactivity') continue
      // Pasó a estar exento (pagó, lo eximieron) o alguien entró y el hook no llegó.
      if (state.exempt || (lastLoginAt && new Date(lastLoginAt) > new Date(req.requestedAt))) {
        await cancelInactivityRequest(w.id, null, now)
        unmarked++
        continue
      }
      const left = new Date(req.scheduledAt).getTime() - now.getTime()
      for (const r of REMINDERS) {
        if (req[r.field] || left > r.days * DAY_MS + REMINDER_SLACK_MS || left <= 0) continue
        await prisma.workspaceDeletionRequest.update({ where: { workspaceId: w.id }, data: { [r.field]: now } })
        await notifyAdmins(w, { stage: r.stage, scheduledAt: req.scheduledAt, lastLoginAt })
          .catch(err => console.error(`[Inactivity] Recordatorio ${r.stage} a ${w.slug}:`, err.message))
        reminders++
        await sleep()
        break // un mail por corrida como mucho
      }
    } catch (err) {
      console.error(`[Inactivity] Error con el workspace ${w.id}:`, err.message)
    }
  }

  if (marked.length) {
    const { sendPlatformNotification, platformCard } = require('./email.service')
    const { escHtml } = require('./email/_shared')
    sendPlatformNotification('deletionRequest', {
      subject: `Inactividad: ${marked.length} workspace(s) marcado(s) para eliminar`,
      bodyHtml: platformCard(`${marked.length} workspace(s) marcado(s) por inactividad`,
        marked.map(({ w, state, scheduledAt }) => [
          escHtml(w.name),
          `${escHtml(w.slug)} · último ingreso ${fmtDate(state.lastLoginAt)} · se elimina el ${fmtDate(scheduledAt)}`,
        ]), '#f59e0b'),
    })
  }

  return { marked: marked.length, reminders, unmarked }
}

/**
 * Última barrera antes de borrar un workspace marcado por inactividad. Si algo cambió
 * desde la marca, cancela la solicitud y devuelve false.
 */
async function verifyInactivityDeletion(workspaceId, now = new Date()) {
  const cfg = await getInactivityConfig()
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: STATE_SELECT })
  const req = w?.deletionRequest
  if (!w || !req || req.cancelledAt || req.reason !== 'inactivity') return false

  let why = null
  if (!cfg.enabled) why = 'el borrado por inactividad está apagado'
  else if (exemptionReason(w)) why = `está exento (${exemptionReason(w)})`
  else {
    const login = await prisma.userLogin.findFirst({
      where:  { workspaceId, loginAt: { gt: req.requestedAt } },
      select: { id: true },
    })
    if (login) why = 'hubo un ingreso después de la marca'
  }
  if (why) {
    await cancelInactivityRequest(workspaceId, null, now)
    console.log(`[Inactivity] Workspace ${workspaceId}: no se borra, ${why}. Marca cancelada.`)
    return false
  }
  return true
}

/**
 * Cron cada 15 min: ejecuta las solicitudes vencidas (las del owner y las de
 * inactividad). `executeWorkspaceDeletion` es inyectable para los tests.
 */
async function executeDueDeletions({ now = new Date(), executeWorkspaceDeletion } = {}) {
  const exec = executeWorkspaceDeletion || require('../controllers/workspace/deletion.controller').executeWorkspaceDeletion
  const due = await prisma.workspaceDeletionRequest.findMany({
    where:  { scheduledAt: { lte: now }, cancelledAt: null },
    select: { workspaceId: true, reason: true, workspace: { select: { name: true, slug: true } } },
  })
  const deleted = []
  for (const r of due) {
    try {
      if (r.reason === 'inactivity' && !(await verifyInactivityDeletion(r.workspaceId, now))) continue
      await exec(r.workspaceId)
      deleted.push(r)
      console.log(`[WorkspaceDeletion] Workspace ${r.workspaceId} (${r.workspace?.slug}) eliminado (${r.reason}).`)
    } catch (err) {
      console.error(`[WorkspaceDeletion] Error eliminando workspace ${r.workspaceId}:`, err.message)
    }
  }

  const byInactivity = deleted.filter(r => r.reason === 'inactivity')
  if (byInactivity.length) {
    const { sendPlatformNotification, platformCard } = require('./email.service')
    const { escHtml } = require('./email/_shared')
    sendPlatformNotification('deletionRequest', {
      subject: `Inactividad: ${byInactivity.length} workspace(s) eliminado(s)`,
      bodyHtml: platformCard('Workspaces eliminados por inactividad',
        byInactivity.map(r => [escHtml(r.workspace?.name ?? `#${r.workspaceId}`), escHtml(r.workspace?.slug ?? '')]), '#dc2626'),
    })
  }
  return { due: due.length, deleted: deleted.length }
}

module.exports = {
  getInactivityConfig,
  exemptionReason,
  inactivityState,
  lastLoginByWorkspace,
  cancelInactivityMark,
  cancelInactivityRequest,
  runInactivitySweep,
  verifyInactivityDeletion,
  executeDueDeletions,
  STATE_SELECT,
}
