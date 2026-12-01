const prisma = require('../lib/prisma')
const { textToHtml } = require('../lib/htmlText')
const { requestAgentId, requestAgentName } = require('./tasks/_shared')
const { DEFAULT_TZ } = require('../utils/dates')
const { eosMeetingDocKey, scorecardNoteDocKey } = require('../lib/collab/docKeys')

// Escribir en las notas de EOS desde el servidor: las notas de la reunión L10 y la
// nota mensual del Scorecard. Las dos son documentos colaborativos (Yjs, ver
// lib/collab/): el editor guarda el estado binario y `notes` es solo el HTML
// derivado, así que un PUT de `notes` se perdía en el próximo guardado del editor.
// Por eso acá solo se puede AGREGAR al final, y se hace sobre el documento vivo.
// Existe para los agentes por MCP (ej. pasar en limpio el acta de la L10); la app
// escribe por el editor, no por acá.

// Se carga al usarse y no arriba: el stack colaborativo (tiptap) es ESM y no hace
// falta para levantar la app — app.js se importa en todos los tests de integración,
// que no lo pueden cargar. En producción index.js ya lo cargó al arrancar.
function appendHtmlToDoc(...args) {
  return require('../lib/collab/hocuspocusServer').appendHtmlToDoc(...args)
}

const WEEK_RE   = /^\d{4}-W\d{2}$/
const PERIOD_RE = /^\d{4}-\d{2}$/
const MAX_CHARS = 50_000

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Lo que agrega un agente queda firmado (nombre + hora): en un documento que
// escriben varias personas, sin esto no hay forma de saber qué puso quién.
async function agentSignature(req) {
  const agentId = requestAgentId(req)
  if (agentId === null) return ''
  let name = requestAgentName(req)
  if (!name) {
    const row = await prisma.mcpToken.findUnique({ where: { id: agentId }, select: { label: true } })
    name = row?.label?.trim() || 'Un agente'
  }
  const when = new Date().toLocaleString('es-AR', {
    timeZone: req.workspace.timezone || DEFAULT_TZ,
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  return `<p><em>Agregado por ${escapeHtml(name)} (agente IA) · ${escapeHtml(when)}</em></p>`
}

async function appendTo(req, res, docKey) {
  const { content } = req.body || {}
  if (typeof content !== 'string') return res.status(400).json({ error: 'content debe ser un string' })
  if (content.length > MAX_CHARS) return res.status(400).json({ error: 'El texto es demasiado largo' })
  const html = textToHtml(content)
  if (!html) return res.status(400).json({ error: 'content no puede estar vacío' })

  const added = await appendHtmlToDoc(docKey, req.workspace.id, (await agentSignature(req)) + html)
  if (!added) return res.status(400).json({ error: 'El contenido no tiene nada que el editor pueda mostrar' })
  return res.json({ ok: true, blocksAdded: added })
}

// POST /api/eos/traction/meetings/:week/notes — body { content }
async function appendMeetingNotes(req, res, next) {
  try {
    const { week } = req.params
    if (!WEEK_RE.test(week)) return res.status(400).json({ error: 'week inválida (formato: YYYY-Www)' })
    await appendTo(req, res, eosMeetingDocKey(req.workspace.id, week))
  } catch (err) { next(err) }
}

// POST /api/eos/scorecard/notes/:period — body { content }
async function appendScorecardNote(req, res, next) {
  try {
    const { period } = req.params
    if (!PERIOD_RE.test(period)) return res.status(400).json({ error: 'Formato de período inválido. Usar YYYY-MM' })
    await appendTo(req, res, scorecardNoteDocKey(req.workspace.id, period))
  } catch (err) { next(err) }
}

module.exports = { appendMeetingNotes, appendScorecardNote }
