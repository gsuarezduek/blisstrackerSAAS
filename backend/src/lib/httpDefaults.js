/**
 * Defaults de los clientes HTTP salientes. Se carga primero en `src/app.js`, así
 * rige para el servidor, los crons, los scripts que importan la app y los tests.
 *
 * Timeout global de axios: sin él, una API externa que acepta la conexión y no
 * contesta deja la request (o el cron) colgada para siempre. 30 s alcanza para
 * todas las APIs de reportes que usamos. Lo que necesita más lo fija por llamada
 * (Apify `run-sync`, 180 s en `services/socialScrape/_shared.js`; PageSpeed, 90 s),
 * y un `timeout` por llamada o en `axios.create` siempre le gana a este.
 *
 * Fuera de axios (inventario del 5/12/2026, para la Fase 8 del plan de auditoría):
 * con timeout propio, `lib/claude.js` (120 s), Stripe (80 s por defecto), los dos
 * `fetch` nativos (AbortSignal) y Google Analytics Data (timeouts por método de
 * gax). Sin tope razonable: OpenAI (10 min por defecto), los SDK de AWS para R2 y
 * SES, el SDK de Resend, nodemailer (socket 10 min) y google-auth-library (gaxios).
 */
const axios = require('axios')

const DEFAULT_TIMEOUT_MS = 30_000

// Algunos tests mockean axios con una fábrica que no trae `defaults`.
if (axios.defaults && !axios.defaults.timeout) {
  axios.defaults.timeout = DEFAULT_TIMEOUT_MS
}

module.exports = { DEFAULT_TIMEOUT_MS }
