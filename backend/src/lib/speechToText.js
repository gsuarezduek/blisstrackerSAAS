const OpenAI = require('openai')

// Proveedores de transcripción de audio (Reuniones → resumen automático), en orden
// de prioridad. Importar siempre desde acá: qué claves hay y con qué modelo se
// decide en un solo lugar. Quien transcribe recorre la lista y, si una clave falla
// por saldo/clave/límite, prueba la siguiente (ver services/transcription.service.js)
// — mismo criterio que los tokens de Apify (lib/apifyTokens.js).
//
// Groq primero: expone la MISMA API que OpenAI (/openai/v1/audio/transcriptions), así
// que alcanza con el SDK de OpenAI apuntando a otra baseURL. whisper-large-v3-turbo
// cuesta US$ 0,04 por hora de audio contra US$ 0,36 de whisper-1 en OpenAI, y tiene
// plan gratuito. Hasta tres claves de Groq (GROQ_API_KEY, GROQ_API_KEY2,
// GROQ_API_KEY3) y OpenAI al final de respaldo si está OPENAI_API_KEY.
//
// `maxRetries: 0`: el SDK reintenta solo los 429 y 5xx (respetando retry-after, que
// en un límite por hora puede ser de minutos). Con varias claves conviene pasar a la
// siguiente en el acto en vez de esperar con la misma.
//
// `label` es el nombre de la variable de entorno: es lo que se loguea (nunca la key)
// y sirve para saber cuál revisar en Railway.

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1'
const GROQ_MODEL = 'whisper-large-v3-turbo'
const GROQ_KEY_VARS = ['GROQ_API_KEY', 'GROQ_API_KEY2', 'GROQ_API_KEY3']

function buildProviders(env = process.env) {
  const list = []
  for (const name of GROQ_KEY_VARS) {
    if (!env[name]) continue
    list.push({
      label: name,
      provider: 'groq',
      model: GROQ_MODEL,
      client: new OpenAI({ apiKey: env[name], baseURL: GROQ_BASE_URL, maxRetries: 0 }),
    })
  }
  if (env.OPENAI_API_KEY) {
    list.push({
      label: 'OPENAI_API_KEY',
      provider: 'openai',
      model: 'whisper-1',
      client: new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 }),
    })
  }
  return list
}

module.exports = { providers: buildProviders(), buildProviders }
