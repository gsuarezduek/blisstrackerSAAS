const prisma = require('../lib/prisma')
const stripe  = require('../lib/stripe')
const { getSetting } = require('../lib/platformSettings')
const { oauthReturnBase } = require('../lib/publicUrls')
const { isLiveSubscription } = require('../lib/stripeSubscriptions')
const { reconcileWorkspaceTier } = require('../services/billingTier.service')

// ── Status map compartido con el webhook ─────────────────────────────────────
const STRIPE_STATUS_MAP = {
  active:             'active',
  past_due:           'past_due',
  canceled:           'cancelled',
  cancelled:          'cancelled',
  trialing:           'trialing',
  incomplete:         'trialing',
  incomplete_expired: 'past_due',
  unpaid:             'past_due',
}

/**
 * La suscripción viva del customer en Stripe (con su última factura), o null. Con una
 * viva, un checkout nuevo crearía una segunda y se cobrarían las dos.
 */
async function findLiveSubscription(customerId) {
  const { data } = await stripe.subscriptions.list({
    customer: customerId,
    status:   'all',
    limit:    20,
    expand:   ['data.latest_invoice'],
  })
  return data.find(isLiveSubscription) ?? null
}

/**
 * A dónde mandar a quien pide pagar teniendo ya una suscripción viva: a pagar la
 * factura pendiente si la hay (past_due, unpaid, incomplete); si no, al Customer Portal.
 */
async function liveSubscriptionUrl(sub, customerId, base) {
  const invoice = sub.latest_invoice
  if (invoice && typeof invoice === 'object' && invoice.status === 'open' && invoice.hosted_invoice_url) {
    return { url: invoice.hosted_invoice_url, action: 'pay_invoice' }
  }
  const session = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: `${base}/billing` })
  return { url: session.url, action: 'portal' }
}

/**
 * Vence los checkouts abiertos del customer antes de crear otro: si quedaron dos pestañas
 * con un checkout cada una, solo el último se puede pagar.
 */
async function expireOpenCheckouts(customerId) {
  const { data } = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 })
  for (const session of data) {
    await stripe.checkout.sessions.expire(session.id)
  }
}

function stripeRequired(res) {
  if (!stripe) {
    res.status(503).json({ error: 'Billing no está configurado en este entorno (falta STRIPE_SECRET_KEY)' })
    return true
  }
  return false
}

function adminOrOwnerOnly(req, res) {
  const role = req.workspaceMember?.role
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Se requieren permisos de administrador para gestionar la suscripción' })
    return true
  }
  return false
}

/**
 * GET /api/billing/status
 * Devuelve estado del trial/suscripción del workspace actual.
 * Accesible para todos los miembros.
 */
async function getStatus(req, res, next) {
  try {
    const workspace = req.workspace
    const sub = await prisma.subscription.findUnique({ where: { workspaceId: workspace.id } })
    const seats = await prisma.workspaceMember.count({
      where: { workspaceId: workspace.id, active: true },
    })
    const freeSeatLimit = await getSetting('freeSeatLimit')

    let trialDaysLeft = null
    if (workspace.status === 'trialing' && workspace.trialEndsAt) {
      const msLeft = new Date(workspace.trialEndsAt) - new Date()
      trialDaysLeft = Math.max(0, Math.ceil(msLeft / (1000 * 60 * 60 * 24)))
    }

    // Plan derivado: Pro si hay suscripción viva; si no (nunca hubo o terminó), Gratis
    // (post-trial) o trial en curso.
    const plan = sub?.stripeSubId && isLiveSubscription(sub)
      ? 'pro'
      : workspace.status === 'trialing'
        ? 'trial'
        : 'free'

    res.json({
      status:       workspace.status,       // trialing | active | past_due | suspended | cancelled
      plan,                                  // pro | free | trial
      trialEndsAt:  workspace.trialEndsAt,
      trialDaysLeft,
      seats,
      freeSeatLimit,                         // límite del plan Gratis (0 = sin plan gratis)
      subscription: sub,
      isAdmin:      req.workspaceMember?.role === 'owner' || req.workspaceMember?.role === 'admin',
    })
  } catch (err) { next(err) }
}

/**
 * POST /api/billing/checkout
 * Crea una sesión de Stripe Checkout para suscribirse. Si el workspace ya tiene una
 * suscripción viva en Stripe no crea otra: devuelve el link para pagar la factura
 * pendiente o el del Customer Portal (`existing: true`).
 * Solo admin/owner.
 */
async function createCheckout(req, res, next) {
  if (stripeRequired(res)) return
  if (adminOrOwnerOnly(req, res)) return
  try {
    const workspace = req.workspace
    const seats = await prisma.workspaceMember.count({
      where: { workspaceId: workspace.id, active: true },
    })

    // Obtener o crear Stripe Customer
    let customerId = workspace.stripeCustomerId
    if (!customerId) {
      const customer = await stripe.customers.create({
        name: workspace.name,
        metadata: { workspaceId: String(workspace.id), slug: workspace.slug },
      })
      await prisma.workspace.update({
        where: { id: workspace.id },
        data:  { stripeCustomerId: customer.id },
      })
      customerId = customer.id
    }

    const base = oauthReturnBase(workspace.slug)

    // Se mira en Stripe y no en la tabla local: la fila puede estar atrasada (webhook
    // pendiente) y el costo de equivocarse es cobrar dos veces.
    const live = await findLiveSubscription(customerId)
    if (live) {
      const { url, action } = await liveSubscriptionUrl(live, customerId, base)
      return res.json({ url, existing: true, action, subscriptionStatus: live.status })
    }
    await expireOpenCheckouts(customerId)

    // Código de invitación redimido al registrarse (descuento/meses gratis): se aplica solo,
    // vía el cupón de Stripe que se creó al dar de alta el código (ver lib/invitationCodes.js).
    const workspaceWithCode = await prisma.workspace.findUnique({
      where:  { id: workspace.id },
      select: { invitationCode: { select: { stripeCouponId: true } } },
    })
    const couponId = workspaceWithCode?.invitationCode?.stripeCouponId || null

    const session = await stripe.checkout.sessions.create({
      customer:    customerId,
      mode:        'subscription',
      line_items:  [{ price: process.env.STRIPE_PRICE_ID, quantity: Math.max(1, seats) }],
      success_url: `${base}/billing?success=1`,
      cancel_url:  `${base}/billing?cancelled=1`,
      metadata:    { workspaceId: String(workspace.id) },
      subscription_data: {
        metadata: { workspaceId: String(workspace.id), slug: workspace.slug },
      },
      ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
    })

    res.json({ url: session.url })
  } catch (err) { next(err) }
}

/**
 * POST /api/billing/portal
 * Abre el Customer Portal de Stripe para gestionar una suscripción existente.
 * Solo owner.
 */
async function createPortal(req, res, next) {
  if (stripeRequired(res)) return
  if (adminOrOwnerOnly(req, res)) return
  try {
    const workspace = req.workspace

    if (!workspace.stripeCustomerId) {
      return res.status(400).json({ error: 'No hay suscripción de Stripe asociada a este workspace' })
    }

    const base = oauthReturnBase(workspace.slug)

    const session = await stripe.billingPortal.sessions.create({
      customer:   workspace.stripeCustomerId,
      return_url: `${base}/billing`,
    })

    res.json({ url: session.url })
  } catch (err) { next(err) }
}

/**
 * POST /api/billing/sync
 * Sincroniza el estado de la suscripción leyendo directo desde Stripe.
 * Llamado por el frontend al volver de Stripe Checkout con ?success=1.
 * Accesible para todos los miembros (la sincronización no modifica nada sensible).
 */
async function syncFromStripe(req, res, next) {
  if (stripeRequired(res)) return
  try {
    const workspace = req.workspace

    if (!workspace.stripeCustomerId) {
      // Sin customer en Stripe todavía — devolver el estado actual sin cambios
      return res.json({ synced: false, status: workspace.status })
    }

    // La suscripción viva del customer; si no hay ninguna, la más reciente. Tomar solo
    // la más reciente dejaba como vigente una cancelada más nueva que la que se cobra.
    const { data: subs } = await stripe.subscriptions.list({
      customer: workspace.stripeCustomerId,
      status:   'all',
      limit:    20,
      expand:   ['data.items'],
    })

    if (!subs.length) {
      return res.json({ synced: false, status: workspace.status })
    }

    const sub      = subs.find(isLiveSubscription) ?? subs[0]
    const ended    = !isLiveSubscription(sub)
    const wsStatus = STRIPE_STATUS_MAP[sub.status] ?? 'past_due'

    await prisma.$transaction([
      // Si terminó, el estado lo decide la regla de Gratis (abajo), no el mapa.
      ...(ended ? [] : [prisma.workspace.update({
        where: { id: workspace.id },
        data:  { status: wsStatus },
      })]),
      prisma.subscription.upsert({
        where:  { workspaceId: workspace.id },
        update: {
          stripeSubId: sub.id,
          status:      sub.status,
          seats:       sub.items.data[0]?.quantity ?? 1,
          periodStart: sub.current_period_start ? new Date(sub.current_period_start * 1000) : null,
          periodEnd:   sub.current_period_end   ? new Date(sub.current_period_end   * 1000) : null,
        },
        create: {
          workspaceId: workspace.id,
          stripeSubId: sub.id,
          status:      sub.status,
          planName:    'pro',
          seats:       sub.items.data[0]?.quantity ?? 1,
          periodStart: sub.current_period_start ? new Date(sub.current_period_start * 1000) : null,
          periodEnd:   sub.current_period_end   ? new Date(sub.current_period_end   * 1000) : null,
        },
      }),
    ])

    const status = ended
      ? (await reconcileWorkspaceTier(workspace.id)) ?? workspace.status
      : wsStatus
    res.json({ synced: true, status })
  } catch (err) { next(err) }
}

/**
 * GET /api/billing/invoices
 * Lista las últimas facturas del workspace desde Stripe.
 * Solo admin/owner.
 */
async function getInvoices(req, res, next) {
  if (stripeRequired(res)) return
  if (adminOrOwnerOnly(req, res)) return
  try {
    const workspace = req.workspace

    if (!workspace.stripeCustomerId) {
      return res.json([])
    }

    const { data: invoices } = await stripe.invoices.list({
      customer: workspace.stripeCustomerId,
      limit:    10,
    })

    res.json(invoices.map(inv => ({
      id:          inv.id,
      number:      inv.number,
      status:      inv.status,           // paid | open | void | uncollectible
      amount:      inv.amount_paid / 100,
      currency:    inv.currency.toUpperCase(),
      date:        new Date(inv.created * 1000),
      periodStart: inv.period_start ? new Date(inv.period_start * 1000) : null,
      periodEnd:   inv.period_end   ? new Date(inv.period_end   * 1000) : null,
      pdfUrl:      inv.invoice_pdf,
      hostedUrl:   inv.hosted_invoice_url,
    })))
  } catch (err) { next(err) }
}

/**
 * Helper: actualiza la cantidad de seats en la suscripción de Stripe.
 * Llamado desde workspace.controller cuando cambia el nro de miembros activos.
 * Es fire-and-forget: los errores se logean pero no propagan.
 */
async function syncSeatsToStripe(workspaceId) {
  if (!stripe) return
  try {
    const sub = await prisma.subscription.findUnique({ where: { workspaceId } })
    if (!sub?.stripeSubId) return                       // sin suscripción activa en Stripe

    const seats     = await prisma.workspaceMember.count({ where: { workspaceId, active: true } })
    const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubId)
    const itemId    = stripeSub.items.data[0]?.id
    if (!itemId) return

    await stripe.subscriptions.update(sub.stripeSubId, {
      items:                 [{ id: itemId, quantity: Math.max(1, seats) }],
      proration_behavior:    'always_invoice',          // cobra o acredita la diferencia inmediatamente
    })

    await prisma.subscription.update({
      where: { workspaceId },
      data:  { seats },
    })

    console.log(`[Stripe] Seats actualizados para workspace ${workspaceId}: ${seats}`)
  } catch (err) {
    console.error(`[Stripe] Error al sincronizar seats para workspace ${workspaceId}:`, err.message)
  }
}

module.exports = { getStatus, createCheckout, createPortal, syncFromStripe, getInvoices, syncSeatsToStripe }
