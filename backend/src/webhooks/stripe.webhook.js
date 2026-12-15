const prisma = require('../lib/prisma')
const stripe  = require('../lib/stripe')
const { sendPaymentSuccessEmail, sendPaymentFailedEmail, sendPlatformNotification, platformCard, escHtml } = require('../services/email.service')
const { isLiveSubscription } = require('../lib/stripeSubscriptions')
const { reconcileWorkspaceTier } = require('../services/billingTier.service')

// Formatea un monto de Stripe (centavos) a string legible.
function fmtAmount(cents, currency) {
  if (cents == null) return null
  return `${(cents / 100).toLocaleString('es-AR', { minimumFractionDigits: 2 })} ${(currency || 'usd').toUpperCase()}`
}

// Devuelve los emails de todos los owners y admins activos del workspace
async function getAdminEmails(workspaceId) {
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId, active: true, role: { in: ['owner', 'admin'] } },
    include: { user: { select: { email: true } } },
  })
  return members.map(m => m.user.email).filter(Boolean)
}

// El payload de un evento viene en la versión de API del ENDPOINT en Stripe (hoy
// 2026-03-25.dahlia), no en la que fija el cliente (lib/stripe.js, 2024-04-10). Desde
// 2025-03-31.basil la factura ya no trae `subscription` (pasó a
// `parent.subscription_details.subscription`) y la suscripción ya no trae
// `current_period_start/end` (pasaron a cada item). Leerlos del evento hacía que los
// handlers de factura cortaran sin hacer nada y que subscription.updated guardara las
// fechas en null.
//
// Por eso del evento solo se toman el tipo y el id: el objeto se vuelve a pedir con el
// cliente fijado, que siempre responde en la forma que este archivo sabe leer, la
// cambie quien la cambie en el dashboard. De paso trae el estado ACTUAL, así que un
// evento que llega tarde o desordenado no pisa uno más nuevo.
async function freshObject(event) {
  const obj = event.data.object
  switch (obj.object) {
    case 'checkout.session': return stripe.checkout.sessions.retrieve(obj.id)
    case 'subscription':     return stripe.subscriptions.retrieve(obj.id)
    case 'invoice':          return stripe.invoices.retrieve(obj.id)
    default:                 return obj
  }
}

// Id de la suscripción de una factura, en la forma vieja o en la de basil en adelante.
function invoiceSubscriptionId(invoice) {
  const id = invoice.subscription ?? invoice.parent?.subscription_details?.subscription
  return id ? String(id?.id ?? id) : null
}

/**
 * Qué es `sub` para el workspace, comparada con la suscripción guardada:
 * - 'current':   es la guardada, o todavía no hay ninguna.
 * - 'successor': es otra, está viva y la guardada ya terminó (se volvió a suscribir).
 * - 'stale':     es otra y ya terminó (una vieja).
 * - 'duplicate': es otra y las dos están vivas: se está cobrando dos veces.
 * La guardada se consulta en Stripe y no en la tabla, que puede estar atrasada.
 */
async function subscriptionRole(workspaceId, sub) {
  const row = await prisma.subscription.findUnique({ where: { workspaceId }, select: { stripeSubId: true } })
  if (!row?.stripeSubId || row.stripeSubId === sub.id) return 'current'
  if (!isLiveSubscription(sub)) return 'stale'
  let stored = null
  try {
    stored = await stripe.subscriptions.retrieve(row.stripeSubId)
  } catch (err) {
    if (err?.code !== 'resource_missing') throw err
  }
  return isLiveSubscription(stored) ? 'duplicate' : 'successor'
}

/**
 * true si el evento es de una suscripción que no es la vigente y no debe tocar nada.
 * Sin esto, `subscription.deleted` de una suscripción vieja dejaba 'cancelled' a un
 * workspace que paga con otra.
 */
async function ignoreUnlessCurrent(event, workspaceId, sub) {
  const role = await subscriptionRole(workspaceId, sub)
  if (role === 'current' || role === 'successor') return false

  if (role === 'stale') {
    console.warn(`[Stripe Webhook] ${event.type}: ${sub.id} no es la suscripción vigente del workspace ${workspaceId}, se ignora`)
    return true
  }
  console.error(`[Stripe Webhook] ${event.type}: el workspace ${workspaceId} tiene dos suscripciones vivas; se ignora ${sub.id}`)
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
  sendPlatformNotification('duplicateSubscription', {
    workspaceId,
    subject: `⚠️ Suscripción duplicada: ${ws?.name ?? `#${workspaceId}`}`,
    bodyHtml: platformCard('⚠️ Dos suscripciones vivas para un workspace', [
      ['Workspace',         escHtml(ws?.name ?? `#${workspaceId}`)],
      ['Suscripción nueva', escHtml(sub.id)],
      ['Evento',            escHtml(event.type)],
      ['Qué hacer',         'Cancelar y reembolsar la que sobra en el dashboard de Stripe'],
    ], '#d97706'),
  })
  return true
}

const HANDLED = new Set([
  'checkout.session.completed', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.payment_succeeded', 'invoice.payment_failed',
])

// Un intento que quedó a medias (el proceso se cayó en el medio) se puede retomar
// después de este tiempo; antes, un duplicado simultáneo recibe 409 y Stripe reintenta.
const CLAIM_TTL_MS = 5 * 60 * 1000

// 'claimed': este pedido lo procesa. 'done': ya se procesó. 'busy': otro lo está procesando.
async function claimEvent(event) {
  try {
    await prisma.stripeEvent.create({ data: { id: event.id, type: event.type } })
    return 'claimed'
  } catch (err) {
    if (err.code !== 'P2002') throw err
  }
  const row = await prisma.stripeEvent.findUnique({ where: { id: event.id } })
  if (row?.processedAt) return 'done'
  const { count } = await prisma.stripeEvent.updateMany({
    where: { id: event.id, processedAt: null, claimedAt: { lt: new Date(Date.now() - CLAIM_TTL_MS) } },
    data:  { claimedAt: new Date() },
  })
  return count ? 'claimed' : 'busy'
}

function markProcessed(id) {
  return prisma.stripeEvent.update({ where: { id }, data: { processedAt: new Date() } })
}

// Falló: se suelta para que el reintento de Stripe lo pueda volver a tomar.
function releaseEvent(id) {
  return prisma.stripeEvent.deleteMany({ where: { id, processedAt: null } })
}

// Errores que un reintento no arregla: el registro de Prisma no existe (workspace
// borrado) o el objeto ya no existe en Stripe.
function isPermanentError(err) {
  return err?.code === 'P2025' || err?.code === 'resource_missing'
}

/**
 * POST /api/billing/webhook
 * Recibe eventos de Stripe. Requiere cuerpo RAW (no JSON parseado).
 * Montado en app.js ANTES de express.json().
 */
async function handleWebhook(req, res) {
  if (!stripe) {
    return res.status(503).json({ error: 'Stripe no configurado' })
  }

  // Sin secreto no hay verificación posible: con '' cualquiera puede firmar un evento
  // (el HMAC con clave vacía se calcula sin saber nada) y activar un workspace gratis.
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) {
    console.error('[Stripe Webhook] Falta STRIPE_WEBHOOK_SECRET: se rechaza el evento')
    return res.status(503).json({ error: 'Webhook de Stripe no configurado' })
  }

  const sig = req.headers['stripe-signature']
  let event

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, secret)
  } catch (err) {
    console.error('[Stripe Webhook] Firma inválida:', err.message)
    return res.status(400).json({ error: `Webhook Error: ${err.message}` })
  }

  console.log(`[Stripe Webhook] ${event.type}`)
  if (!HANDLED.has(event.type)) return res.json({ received: true })

  // Idempotencia: Stripe entrega "al menos una vez" y reintenta ante cualquier respuesta
  // que no sea 2xx. Ver StripeEvent en schema.prisma.
  let claim
  try {
    claim = await claimEvent(event)
  } catch (err) {
    console.error('[Stripe Webhook] No se pudo registrar el evento:', err.message)
    return res.status(500).json({ error: 'No se pudo registrar el evento' })
  }
  if (claim === 'done') return res.json({ received: true, duplicate: true })
  // Otro pedido lo está procesando ahora: que Stripe reintente más tarde.
  if (claim === 'busy') return res.status(409).json({ error: 'El evento se está procesando' })

  try {
    await processEvent(event)
    await markProcessed(event.id)
    res.json({ received: true })
  } catch (err) {
    if (isPermanentError(err)) {
      // Reintentar no lo arregla (el workspace o el objeto ya no existen): se da por
      // procesado para que Stripe no insista días ni termine deshabilitando el endpoint.
      console.warn(`[Stripe Webhook] ${event.type} ${event.id} descartado:`, err.message)
      await markProcessed(event.id).catch(() => {})
      return res.json({ received: true, skipped: true })
    }
    console.error(`[Stripe Webhook] Error procesando ${event.type} ${event.id}:`, err)
    await releaseEvent(event.id).catch(() => {})
    // 500: Stripe reintenta (hasta 3 días, con espera creciente).
    res.status(500).json({ error: 'No se pudo procesar el evento' })
  }
}

// El trabajo de cada evento. Lanza ante un error: handleWebhook decide si Stripe reintenta.
async function processEvent(event) {
  const object = await freshObject(event)

  switch (event.type) {

    // ── Usuario completó el checkout ─────────────────────────────────────
    case 'checkout.session.completed': {
      const session     = object
      const workspaceId = Number(session.metadata?.workspaceId)
      if (!workspaceId) break

      const stripeSubId = String(session.subscription?.id ?? session.subscription)
      const stripeSub   = await stripe.subscriptions.retrieve(stripeSubId)
      if (await ignoreUnlessCurrent(event, workspaceId, stripeSub)) break

      const seats     = stripeSub.items.data[0]?.quantity ?? 1
      const periodEnd = stripeSub.current_period_end
        ? new Date(stripeSub.current_period_end * 1000) : null

      await prisma.$transaction([
        prisma.workspace.update({
          where: { id: workspaceId },
          data:  { status: 'active' },
        }),
        prisma.subscription.upsert({
          where:  { workspaceId },
          update: {
            stripeSubId,
            status:      'active',
            seats,
            periodStart: stripeSub.current_period_start
              ? new Date(stripeSub.current_period_start * 1000) : null,
            periodEnd,
          },
          create: {
            workspaceId,
            stripeSubId,
            status:      'active',
            planName:    'pro',
            seats,
            periodStart: stripeSub.current_period_start
              ? new Date(stripeSub.current_period_start * 1000) : null,
            periodEnd,
          },
        }),
      ])

      // Notificar por email a los owners/admins del workspace
      const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
      const adminEmails = await getAdminEmails(workspaceId)
      if (adminEmails.length) {
        sendPaymentSuccessEmail(adminEmails, workspace?.name ?? '', seats, periodEnd, workspaceId)
          .catch(err => console.error('[Webhook] Error enviando email de pago:', err.message))
      }

      // Aviso interno: activación de suscripción Pro.
      sendPlatformNotification('paymentSuccess', {
        workspaceId,
        subject: `💰 Suscripción activada: ${workspace?.name ?? `#${workspaceId}`}`,
        bodyHtml: platformCard('💰 Nueva suscripción Pro', [
          ['Workspace',        escHtml(workspace?.name ?? `#${workspaceId}`)],
          ['Seats',            String(seats)],
          ['Próximo cobro',    periodEnd ? new Date(periodEnd).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' }) : null],
          ['Evento',           'Activación (checkout)'],
        ], '#16a34a'),
      })
      break
    }

    // ── Suscripción modificada (upgrade, downgrade, reactivación) ────────
    case 'customer.subscription.updated': {
      const sub         = object
      const workspaceId = Number(sub.metadata?.workspaceId)
      if (!workspaceId) break

      const statusMap = {
        active:             'active',
        past_due:           'past_due',
        canceled:           'cancelled',
        trialing:           'trialing',
        incomplete:         'trialing',
        incomplete_expired: 'past_due',
        unpaid:             'past_due',
      }
      const wsStatus = statusMap[sub.status] ?? 'past_due'
      if (await ignoreUnlessCurrent(event, workspaceId, sub)) break
      // Terminó (cancelada o primer pago vencido): el workspace pasa a las reglas de
      // Gratis en vez de quedar 'cancelled' (decisión del dueño, dic 2026).
      const ended = !isLiveSubscription(sub)

      await prisma.$transaction([
        ...(ended ? [] : [prisma.workspace.update({ where: { id: workspaceId }, data: { status: wsStatus } })]),
        prisma.subscription.upsert({
          where:  { workspaceId },
          update: {
            stripeSubId: sub.id,   // la misma, o la que reemplaza a una que terminó
            status: sub.status,
            seats:  sub.items.data[0]?.quantity ?? 1,
            periodStart: sub.current_period_start
              ? new Date(sub.current_period_start * 1000) : null,
            periodEnd:   sub.current_period_end
              ? new Date(sub.current_period_end   * 1000) : null,
          },
          create: {
            workspaceId,
            stripeSubId: sub.id,
            status:      sub.status,
            planName:    'pro',
            seats:       sub.items.data[0]?.quantity ?? 1,
            periodStart: sub.current_period_start
              ? new Date(sub.current_period_start * 1000) : null,
            periodEnd:   sub.current_period_end
              ? new Date(sub.current_period_end   * 1000) : null,
          },
        }),
      ])
      if (ended) await reconcileWorkspaceTier(workspaceId)
      break
    }

    // ── Suscripción cancelada ────────────────────────────────────────────
    case 'customer.subscription.deleted': {
      const sub         = object
      const workspaceId = Number(sub.metadata?.workspaceId)
      if (!workspaceId) break
      if (await ignoreUnlessCurrent(event, workspaceId, sub)) break

      // Pasa a las reglas de Gratis (hasta N usuarios: active; más: past_due, se lee
      // pero no se escribe hasta desactivar gente o volver a pagar). Antes quedaba
      // 'cancelled' y el middleware bloqueaba hasta la lectura.
      await prisma.subscription.updateMany({ where: { workspaceId }, data: { status: 'cancelled' } })
      await reconcileWorkspaceTier(workspaceId)

      // Aviso interno: churn.
      const cancelledWs = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
      sendPlatformNotification('cancellation', {
        workspaceId,
        subject: `🚪 Suscripción cancelada: ${cancelledWs?.name ?? `#${workspaceId}`}`,
        bodyHtml: platformCard('🚪 Cancelación de suscripción (churn)', [
          ['Workspace', escHtml(cancelledWs?.name ?? `#${workspaceId}`)],
          ['Seats',     String(sub.items.data[0]?.quantity ?? '—')],
        ], '#dc2626'),
      })
      break
    }

    // ── Pago exitoso ─────────────────────────────────────────────────────
    case 'invoice.payment_succeeded': {
      const invoice = object
      const subId   = invoiceSubscriptionId(invoice)
      if (!subId) break
      const sub         = await stripe.subscriptions.retrieve(subId)
      const workspaceId = Number(sub.metadata?.workspaceId)
      if (!workspaceId) break
      if (await ignoreUnlessCurrent(event, workspaceId, sub)) break

      await prisma.workspace.update({ where: { id: workspaceId }, data: { status: 'active' } })

      // Aviso interno solo en renovaciones (subscription_cycle); la primera
      // factura (subscription_create) ya se avisó en checkout.session.completed.
      if (invoice.billing_reason === 'subscription_cycle') {
        const renewedWs = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
        sendPlatformNotification('paymentSuccess', {
          workspaceId,
          subject: `💰 Renovación cobrada: ${renewedWs?.name ?? `#${workspaceId}`}`,
          bodyHtml: platformCard('💰 Renovación de suscripción', [
            ['Workspace', escHtml(renewedWs?.name ?? `#${workspaceId}`)],
            ['Monto',     fmtAmount(invoice.amount_paid, invoice.currency)],
            ['Evento',    'Renovación (ciclo)'],
          ], '#16a34a'),
        })
      }
      break
    }

    // ── Pago fallido ─────────────────────────────────────────────────────
    case 'invoice.payment_failed': {
      const invoice = object
      const subId   = invoiceSubscriptionId(invoice)
      if (!subId) break
      const sub         = await stripe.subscriptions.retrieve(subId)
      const workspaceId = Number(sub.metadata?.workspaceId)
      if (!workspaceId) break
      if (await ignoreUnlessCurrent(event, workspaceId, sub)) break

      await prisma.workspace.update({ where: { id: workspaceId }, data: { status: 'past_due' } })

      // Notificar a los owners/admins
      const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
      const adminEmails = await getAdminEmails(workspaceId)
      if (adminEmails.length) {
        sendPaymentFailedEmail(adminEmails, workspace?.name ?? '', workspaceId)
          .catch(err => console.error('[Webhook] Error enviando email de fallo de pago:', err.message))
      }

      // Aviso interno: morosidad / tarjeta rechazada.
      sendPlatformNotification('paymentFailed', {
        workspaceId,
        subject: `❌ Pago fallido: ${workspace?.name ?? `#${workspaceId}`}`,
        bodyHtml: platformCard('❌ Fallo de pago', [
          ['Workspace', escHtml(workspace?.name ?? `#${workspaceId}`)],
          ['Monto',     fmtAmount(invoice.amount_due, invoice.currency)],
          ['Estado',    'past_due'],
        ], '#dc2626'),
      })
      break
    }

    default:
      break
  }
}

module.exports = { handleWebhook, invoiceSubscriptionId, subscriptionRole }
