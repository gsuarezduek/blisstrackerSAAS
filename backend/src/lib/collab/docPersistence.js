// Persistencia de los documentos colaborativos: cómo leer/escribir el par
// (notesYdoc binario, notes HTML derivado) de cada tipo de recurso. Un handler
// por prefijo de docKey ("meeting:<id>", "lead:<id>", "eosMeeting:<ws>:<week>") — sumar
// un 4° campo colaborativo a futuro es agregar una entrada acá, sin tocar
// hocuspocusServer.js ni docAccess.js.
const prisma = require('../prisma')
const Y = require('yjs')
const { TiptapTransformer } = require('@hocuspocus/transformer')
const { generateHTML, generateJSON } = require('@tiptap/html/server')
const { collabExtensions } = require('./extensions')
const { parseDocKey, scopedKey } = require('./docKeys')

// Mismo nombre de field que usa `Collaboration.configure({ field: 'default' })`
// (default de la extensión) del lado del cliente — tiene que matchear para que
// el servidor lea/escriba el fragmento correcto del Y.Doc.
const FIELD = 'default'


const HANDLERS = {
  meeting: {
    async load(rawId, workspaceId) {
      const id = Number(rawId)
      if (!id) return null
      return prisma.projectMeeting.findFirst({
        where: { id, workspaceId },
        select: { notes: true, notesYdoc: true },
      })
    },
    async save(rawId, data) {
      const id = Number(rawId)
      if (!id) return
      await prisma.projectMeeting.update({ where: { id }, data })
    },
  },
  lead: {
    async load(rawId, workspaceId) {
      const id = Number(rawId)
      if (!id) return null
      return prisma.lead.findFirst({
        where: { id, workspaceId },
        select: { notes: true, notesYdoc: true },
      })
    },
    async save(rawId, data) {
      const id = Number(rawId)
      if (!id) return
      await prisma.lead.update({ where: { id }, data })
    },
  },
  eosMeeting: {
    // La reunión L10 se crea al vuelo (mismo criterio que upsertMeeting en
    // eosTraction.controller.js) — si todavía no hay fila para esta semana, no
    // hay nada que cargar; se crea recién cuando hay algo que guardar.
    async load(rawId, workspaceId) {
      const week = scopedKey(rawId, workspaceId)
      if (!week) return null
      return prisma.eOSMeeting.findUnique({
        where: { workspaceId_week: { workspaceId, week } },
        select: { notes: true, notesYdoc: true },
      })
    },
    async save(rawId, data, workspaceId) {
      const week = scopedKey(rawId, workspaceId)
      if (!week) return
      await prisma.eOSMeeting.upsert({
        where: { workspaceId_week: { workspaceId, week } },
        create: { workspaceId, week, ...data },
        update: data,
      })
    },
  },
  // Nota mensual del Scorecard EOS (ver eosScorecard.controller.js) — mismo
  // criterio "se crea al vuelo" que eosMeeting: no hay fila hasta que hay algo
  // que guardar. `rawId` es "<ws>:<YYYY-MM>" (ver scopedKey).
  scorecardNote: {
    async load(rawId, workspaceId) {
      const period = scopedKey(rawId, workspaceId)
      if (!period) return null
      return prisma.eOSScorecardNote.findUnique({
        where: { workspaceId_period: { workspaceId, period } },
        select: { notes: true, notesYdoc: true },
      })
    },
    async save(rawId, data, workspaceId) {
      const period = scopedKey(rawId, workspaceId)
      if (!period) return
      await prisma.eOSScorecardNote.upsert({
        where: { workspaceId_period: { workspaceId, period } },
        create: { workspaceId, period, ...data },
        update: data,
      })
    },
  },
}

// { notes: string|null, notesYdoc: Buffer|null } | null (null = el recurso no
// existe en este workspace, o el docKey no matchea ningún tipo conocido).
async function loadDoc(docKey, workspaceId) {
  const parsed = parseDocKey(docKey)
  const handler = parsed && HANDLERS[parsed.kind]
  if (!handler) return null
  return handler.load(parsed.rawId, workspaceId)
}

async function saveDoc(docKey, workspaceId, ydoc) {
  const parsed = parseDocKey(docKey)
  const handler = parsed && HANDLERS[parsed.kind]
  if (!handler) return
  const bytes = Buffer.from(Y.encodeStateAsUpdate(ydoc))
  const html = ydocToHtml(ydoc)
  await handler.save(parsed.rawId, { notes: html, notesYdoc: bytes }, workspaceId)
}

function ydocToHtml(ydoc) {
  const json = TiptapTransformer.fromYdoc(ydoc, FIELD)
  return generateHTML(json, collabExtensions)
}

// Bootstrap: HTML plano existente (de antes de este cambio) → bytes de un Y.Doc
// nuevo, para aplicar sobre el doc real de la sesión (ver onLoadDocument en
// hocuspocusServer.js). Se usa una sola vez por documento — después de la primera
// conversión, `notesYdoc` queda poblado y este camino no se vuelve a tomar.
function htmlToYdocBytes(html) {
  const json = generateJSON(html, collabExtensions)
  const ydoc = TiptapTransformer.toYdoc(json, FIELD, collabExtensions)
  return Buffer.from(Y.encodeStateAsUpdate(ydoc))
}

// Agrega `html` AL FINAL de un Y.Doc vivo, sin tocar lo que ya tiene: es la forma
// de escribir desde el servidor (un agente por MCP) en un documento que alguien
// puede estar editando en ese momento. Reemplazar la columna `notes` no sirve —
// cuando el doc ya tiene `notesYdoc`, el HTML es derivado y el próximo guardado
// del editor lo pisa. Se arma un Y.Doc aparte con el HTML nuevo (mismo esquema
// del editor, así que lo que el editor no admite se descarta) y se clonan sus
// nodos al final del fragmento. Si el documento era solo el párrafo vacío con el
// que arranca el editor, se reemplaza en vez de dejar una línea en blanco arriba.
// Devuelve cuántos bloques agregó.
function appendHtmlToYdoc(ydoc, html) {
  const src = new Y.Doc()
  Y.applyUpdate(src, htmlToYdocBytes(html))
  const nodes = src.getXmlFragment(FIELD).toArray().map(n => n.clone())
  if (!nodes.length) return 0
  const target = ydoc.getXmlFragment(FIELD)
  ydoc.transact(() => {
    if (target.length === 1) {
      const only = target.get(0)
      if (only instanceof Y.XmlElement && only.nodeName === 'paragraph' && only.length === 0) target.delete(0, 1)
    }
    target.insert(target.length, nodes)
  })
  return nodes.length
}

module.exports = { parseDocKey, loadDoc, saveDoc, ydocToHtml, htmlToYdocBytes, appendHtmlToYdoc, FIELD }
