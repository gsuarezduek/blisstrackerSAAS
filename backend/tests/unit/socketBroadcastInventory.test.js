/**
 * Todo lo que se emite a `workspace:<id>` le llega a cada miembro conectado, tenga o
 * no acceso al módulo o al proyecto. Por eso esas emisiones llevan solo
 * identificadores y el tipo de cambio: el cliente recarga por HTTP, que es donde se
 * validan los permisos. Antes viajaban mensajes de WhatsApp, piezas y comentarios de
 * Contenido y eventos del Calendario completos, incluso de proyectos privados.
 *
 * Este test recorre `src/` y junta cada `emitTo(\`workspace:...\`)`. Una emisión
 * nueva tiene que sumarse a ALLOWED (y a la tabla de docs/claude/chat.md, "Qué viaja
 * por el socket") después de revisar que su payload no lleva contenido.
 */
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '../../src')

// evento → por qué es seguro mandarlo a todo el workspace.
const ALLOWED = {
  'chat:unread':             'ids de canal y autor',
  'chat:read':               'ids de canal y persona',
  'voice:presence':          'quién está en una llamada: nombres de gente del mismo workspace',
  'calendar:event:created':  'id',
  'calendar:event:updated':  'id',
  'calendar:event:deleted':  'id',
  'calendar:event:responded': 'id',
  'content:piece:created':   'ids de proyecto y pieza',
  'content:piece:updated':   'ids de proyecto y pieza',
  'content:piece:deleted':   'ids de proyecto y pieza',
  'content:comment:new':     'ids de proyecto, pieza y comentario',
  'content:comment:deleted': 'ids de proyecto, pieza y comentario',
  'whatsapp:message':        'ids de conversación y mensaje',
  'whatsapp:status':         'id del mensaje en Meta y estado de entrega',
  'whatsapp:read':           'id de conversación y si quedó leída',
  'whatsapp:bot':            'id de conversación y quién la atiende (bot, persona o agente)',
  'whatsapp:health':         'id de la cuenta y estado del webhook',
}

// Lo que delata contenido en el payload: un objeto armado con un format*, o una
// clave que trae el registro entero en vez de su id.
const LEAKY = /format\w*\(|\b(message|comment|event|piece)\s*[:,}]|\bfullMessage\b/

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : (p.endsWith('.js') ? [p] : [])
  })
}

function workspaceEmits() {
  const out = []
  for (const file of walk(SRC)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      const m = line.match(/emitTo\(`workspace:\$\{[^}]+\}`,\s*'([^']+)',\s*(.*)\)\s*;?\s*$/)
      if (m) out.push({ where: `${path.relative(SRC, file)}:${i + 1}`, event: m[1], payload: m[2] })
      else if (/emitTo\(`workspace:/.test(line)) out.push({ where: `${path.relative(SRC, file)}:${i + 1}`, event: null, payload: line.trim() })
    })
  }
  return out
}

// Todavía mandan el registro entero; cada corrección los saca de acá.
const PENDING = new Set(['content:piece:created', 'content:piece:updated', 'content:comment:new', 'whatsapp:message'])

const emits = workspaceEmits()

test('el inventario encuentra las emisiones', () => {
  expect(emits.length).toBeGreaterThan(20)
})

test('cada emisión está en una línea, para que este test la pueda leer', () => {
  expect(emits.filter(e => e.event === null)).toEqual([])
})

test('ningún evento a todo el workspace queda sin revisar', () => {
  const unknown = emits.filter(e => !(e.event in ALLOWED)).map(e => `${e.where} ${e.event}`)
  expect(unknown).toEqual([])
})

test('los payloads llevan identificadores, no el registro entero', () => {
  const leaky = emits.filter(e => !PENDING.has(e.event) && LEAKY.test(e.payload)).map(e => `${e.where} ${e.event} ${e.payload}`)
  expect(leaky).toEqual([])
})
