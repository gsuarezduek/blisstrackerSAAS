// Estados de Stripe en los que una suscripción sigue viva (cobrando o por cobrar).
// Criterio único para el checkout (no crear una segunda), el webhook (no dejar que una
// suscripción vieja pise el estado de la vigente) y la conciliación diaria.
const LIVE_SUB_STATUSES = new Set(['active', 'past_due', 'unpaid', 'trialing', 'incomplete', 'paused'])

const isLiveSubscription = (sub) => !!sub && LIVE_SUB_STATUSES.has(sub.status)

// Estado del workspace para una suscripción VIVA. Una que terminó no se mapea: el
// workspace pasa a las reglas del plan Gratis (billingTier.service.js).
const WORKSPACE_STATUS_FOR = {
  active:     'active',
  past_due:   'past_due',
  unpaid:     'past_due',
  trialing:   'trialing',
  incomplete: 'trialing',
  paused:     'past_due',
}
const workspaceStatusFor = (stripeStatus) => WORKSPACE_STATUS_FOR[stripeStatus] ?? 'past_due'

module.exports = { LIVE_SUB_STATUSES, isLiveSubscription, workspaceStatusFor }
