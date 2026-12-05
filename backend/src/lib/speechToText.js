const OpenAI = require('openai')

// Cliente único de transcripción de audio (Reuniones → resumen automático). Importar
// siempre desde acá: el proveedor y el modelo se deciden en un solo lugar.
//
// Groq primero: expone la MISMA API que OpenAI (/openai/v1/audio/transcriptions), así
// que alcanza con el SDK de OpenAI apuntando a otra baseURL. whisper-large-v3-turbo
// cuesta US$ 0,04 por hora de audio contra US$ 0,36 de whisper-1 en OpenAI, y tiene
// plan gratuito. OpenAI queda de respaldo si no hay GROQ_API_KEY (para poder volver
// atrás sin tocar código).
//
// El SDK de OpenAI lanza en el constructor si falta la key: por eso, igual que
// lib/stripe.js, sin ninguna de las dos queda `client: null` y los callers lo
// chequean (ver services/transcription.service.js).
function build() {
  if (process.env.GROQ_API_KEY) {
    return {
      provider: 'groq',
      client: new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: 'https://api.groq.com/openai/v1' }),
      model: 'whisper-large-v3-turbo',
    }
  }
  if (process.env.OPENAI_API_KEY) {
    return { provider: 'openai', client: new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), model: 'whisper-1' }
  }
  return { provider: null, client: null, model: null }
}

module.exports = build()
