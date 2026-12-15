// Estados de Stripe en los que una suscripción sigue viva (cobrando o por cobrar).
// Criterio único para el checkout (no crear una segunda) y el webhook (no dejar que una
// suscripción vieja pise el estado de la vigente).
const LIVE_SUB_STATUSES = new Set(['active', 'past_due', 'unpaid', 'trialing', 'incomplete', 'paused'])

const isLiveSubscription = (sub) => !!sub && LIVE_SUB_STATUSES.has(sub.status)

module.exports = { LIVE_SUB_STATUSES, isLiveSubscription }
