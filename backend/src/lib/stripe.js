const Stripe = require('stripe')

// Si la key no está configurada, devolvemos un objeto nulo para que el servidor
// arranque sin crash — las rutas de billing mostrarán error descriptivo.
const key = process.env.STRIPE_SECRET_KEY || ''
const stripe = key ? new Stripe(key, { apiVersion: '2024-04-10' }) : null

// Con la key y sin el secreto del webhook, el cobro funciona pero ningún evento de Stripe
// se acepta (stripe.webhook.js responde 503): avisarlo al arrancar, no al primer pago.
if (stripe && !process.env.STRIPE_WEBHOOK_SECRET) {
  console.error('[Stripe] STRIPE_WEBHOOK_SECRET no está configurado: el webhook rechazará todos los eventos')
}

module.exports = stripe
