// Acciones que vía MCP quedan reservadas a una persona (conectar o desconectar
// el número de WhatsApp, cargar credenciales…). Se chequea en la API y no solo
// por la ausencia de una tool: la regla no depende de qué tools existan. Mismo
// criterio y mismo código (`HUMAN_ONLY`) que rejectAgent de Mailing
// (controllers/mailing/_shared.js).
const { requestAgentId } = require('../controllers/tasks/_shared')

function humanOnly(error) {
  return (req, res, next) => {
    if (requestAgentId(req) === null) return next()
    res.status(403).json({ error, code: 'HUMAN_ONLY' })
  }
}

module.exports = { humanOnly }
