/**
 * Conciliación diaria con Stripe (cron 04:00 ART, después de la regla del plan Gratis).
 *
 * El estado local de billing se mantiene con webhooks y con `syncSeatsToStripe`, que
 * solo loguea si falla: un evento perdido o un cambio de usuarios que no llegó a Stripe
 * quedaba desalineado para siempre. Acá se compara, por workspace, lo que dice Stripe
 * con lo que dice la base.
 *
 * Se corrige solo lo SEGURO, que es alinear la base con Stripe (lo mismo que habría
 * hecho el webhook):
 *   - la fila `Subscription` (id vigente, estado, seats, período);
 *   - el estado del workspace según su suscripción viva;
 *   - una suscripción que la base cree viva y en Stripe terminó → reglas del plan Gratis.
 *
 * Lo que cambia lo que se cobra, o pide una decisión, NO se toca y se avisa al
 * SuperAdmin (aviso interno `stripeReconcile`, sin toggle):
 *   - dos suscripciones vivas para un workspace (cobro doble);
 *   - una suscripción viva sin workspace (por ejemplo, de uno borrado antes de que el
 *     borrado cancelara en Stripe);
 *   - seats cobrados distintos de los usuarios activos;
 *   - workspace suspendido/cancelado a mano, o exento de billing, con suscripción viva.
 */
const prisma = require('../lib/prisma')
const stripe = require('../lib/stripe')
const { LIVE_SUB_STATUSES, isLiveSubscription, workspaceStatusFor } = require('../lib/stripeSubscriptions')
const { reconcileWorkspaceTier } = require('./billingTier.service')
const { sendPlatformNotification, platformCard, escHtml } = require('./email.service')

const MANUAL_STATUSES = new Set(['suspended', 'cancelled'])

const subSeats = (sub) => sub.items?.data?.[0]?.quantity ?? 1
const toDate   = (t) => (t ? new Date(t * 1000) : null)
const idOf     = (v) => (v == null ? null : String(v?.id ?? v))

/** Todas las suscripciones vivas de la cuenta (una lista paginada por estado). */
async function listLiveSubscriptions() {
  const all = []
  for (const status of LIVE_SUB_STATUSES) {
    const page = await stripe.subscriptions.list({ status, limit: 100 }).autoPagingToArray({ limit: 10000 })
    all.push(...page)
  }
  return all
}

const WS_SELECT = {
  id: true, name: true, slug: true, status: true, billingExempt: true, stripeCustomerId: true,
  subscription: { select: { stripeSubId: true, status: true, seats: true } },
}

async function reconcileWorkspace(ws, subs, activeSeats, report) {
  const name  = ws.name ?? `#${ws.id}`
  const local = ws.subscription
  const issue = (label, detail) => report.issues.push({ workspaceId: ws.id, label: `${name}: ${label}`, detail })
  const fix   = (detail) => report.fixes.push({ workspaceId: ws.id, label: name, detail })

  if (ws.billingExempt) {
    if (subs.length) issue('exento de billing con suscripción viva', `Stripe cobra ${subs.map(s => s.id).join(', ')}`)
    return
  }
  if (subs.length > 1) {
    issue('dos o más suscripciones vivas', `${subs.map(s => `${s.id} (${s.status})`).join(', ')}: cancelar y reembolsar la que sobra en Stripe`)
    return
  }

  if (subs.length === 1) {
    const sub   = subs[0]
    const seats = subSeats(sub)

    if (MANUAL_STATUSES.has(ws.status)) {
      issue(`está ${ws.status === 'suspended' ? 'suspendido' : 'cancelado'} a mano y Stripe sigue cobrando`, `${sub.id} (${sub.status})`)
    } else {
      const want = workspaceStatusFor(sub.status)
      if (ws.status !== want) {
        await prisma.workspace.update({ where: { id: ws.id }, data: { status: want } })
        fix(`estado ${ws.status} → ${want} (Stripe: ${sub.status})`)
      }
    }

    if (!local || local.stripeSubId !== sub.id || local.status !== sub.status || local.seats !== seats) {
      const data = {
        stripeSubId: sub.id, status: sub.status, seats,
        periodStart: toDate(sub.current_period_start), periodEnd: toDate(sub.current_period_end),
      }
      await prisma.subscription.upsert({
        where:  { workspaceId: ws.id },
        update: data,
        create: { workspaceId: ws.id, planName: 'pro', ...data },
      })
      fix(`suscripción local alineada con ${sub.id} (${sub.status}, ${seats} seats)`)
    }

    // Cobrar distinto cambia la factura del cliente: se avisa, no se toca.
    const expected = Math.max(1, activeSeats)
    if (expected !== seats) {
      issue('seats distintos', `Stripe cobra ${seats} y hay ${activeSeats} usuario(s) activo(s); revisar y ajustar la cantidad en Stripe`)
    }
    return
  }

  // Sin suscripción viva en Stripe, pero la base cree que sí: se perdió el aviso de baja.
  if (local?.stripeSubId && isLiveSubscription(local)) {
    const real = await stripe.subscriptions.retrieve(local.stripeSubId).catch(err => {
      if (err?.code === 'resource_missing') return null
      throw err
    })
    if (isLiveSubscription(real)) return // se activó entre el listado y ahora
    await prisma.subscription.update({ where: { workspaceId: ws.id }, data: { status: real?.status ?? 'cancelled' } })
    const next = await reconcileWorkspaceTier(ws.id)
    fix(`${local.stripeSubId} terminó en Stripe (${real?.status ?? 'no existe'}): reglas del plan Gratis${next ? ` → ${next}` : ''}`)
  }
}

async function notify(report) {
  if (!report.issues.length) return
  const rows = report.issues.map(i => [escHtml(i.label), escHtml(i.detail)])
  if (report.fixes.length) rows.push(['Corregido solo', escHtml(`${report.fixes.length} diferencia(s) de la base (ver logs de [StripeReconcile])`)])
  sendPlatformNotification('stripeReconcile', {
    subject:  `⚠️ Conciliación con Stripe: ${report.issues.length} diferencia(s) para revisar`,
    bodyHtml: platformCard('Diferencias con Stripe que hay que revisar a mano', rows, '#d97706'),
  })
}

/**
 * @returns {Promise<{ checked: number, fixes: object[], issues: object[] } | null>}
 *   null si Stripe no está configurado.
 */
async function reconcileStripeBilling() {
  if (!stripe) return null
  const report = { checked: 0, fixes: [], issues: [] }

  const live = await listLiveSubscriptions()
  const workspaces = await prisma.workspace.findMany({
    where:  { OR: [{ stripeCustomerId: { not: null } }, { subscription: { stripeSubId: { not: null } } }] },
    select: WS_SELECT,
  })

  // Una suscripción viva puede apuntar (por metadata) a un workspace que la base no
  // asocia con Stripe: se lo suma antes de decidir que es huérfana.
  const known = new Set(workspaces.map(w => w.id))
  const extraIds = [...new Set(live.map(s => Number(s.metadata?.workspaceId)).filter(id => id && !known.has(id)))]
  if (extraIds.length) {
    workspaces.push(...await prisma.workspace.findMany({ where: { id: { in: extraIds } }, select: WS_SELECT }))
  }

  const byId       = new Map(workspaces.map(w => [w.id, w]))
  const byCustomer = new Map(workspaces.filter(w => w.stripeCustomerId).map(w => [w.stripeCustomerId, w]))
  const liveByWs   = new Map()
  for (const sub of live) {
    const ws = byId.get(Number(sub.metadata?.workspaceId)) ?? byCustomer.get(idOf(sub.customer))
    if (!ws) {
      report.issues.push({
        workspaceId: null,
        label:  `Suscripción ${sub.id} (${sub.status}) sin workspace`,
        detail: `customer ${idOf(sub.customer)}: Stripe cobra a un workspace que no existe; cancelarla en Stripe`,
      })
      continue
    }
    if (!liveByWs.has(ws.id)) liveByWs.set(ws.id, [])
    liveByWs.get(ws.id).push(sub)
  }

  const counts = await prisma.workspaceMember.groupBy({
    by: ['workspaceId'],
    where: { workspaceId: { in: workspaces.map(w => w.id) }, active: true },
    _count: { _all: true },
  })
  const seatsByWs = new Map(counts.map(c => [c.workspaceId, c._count._all]))

  for (const ws of workspaces) {
    report.checked++
    try {
      await reconcileWorkspace(ws, liveByWs.get(ws.id) ?? [], seatsByWs.get(ws.id) ?? 0, report)
    } catch (err) {
      report.issues.push({ workspaceId: ws.id, label: `${ws.name ?? `#${ws.id}`}: no se pudo conciliar`, detail: err.message })
    }
  }

  for (const f of report.fixes) console.log(`[StripeReconcile] ${f.label}: ${f.detail}`)
  for (const i of report.issues) console.warn(`[StripeReconcile] ${i.label}: ${i.detail}`)
  console.log(`[StripeReconcile] ${report.checked} workspace(s), ${live.length} suscripción(es) viva(s), ${report.fixes.length} corrección(es), ${report.issues.length} diferencia(s) para revisar.`)

  await notify(report)
  return report
}

module.exports = { reconcileStripeBilling }
