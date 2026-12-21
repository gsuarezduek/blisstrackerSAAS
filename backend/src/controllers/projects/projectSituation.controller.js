const prisma = require('../../lib/prisma')
const { isAdmin } = require('../../lib/projectAccess')
const { requestAgentId, requestAgentName } = require('../tasks/_shared')
const { resolveProjectId } = require('./_shared')
const { assertToggleEnabled } = require('./projectSettings.controller')
const { NEWEST_FIRST, latestEntry, isBlankHtml, situationDocKey } = require('../../lib/situationSheets')

// Situación de la cuenta: hojas que se acumulan por proyecto (ProjectSituationEntry).
// La más nueva es la "actual" — la única editable; las anteriores quedan como historial
// de solo lectura. Leer/crear/editar está abierto a cualquier miembro del workspace (la
// situación es información compartida, mismo criterio que tenía el campo único de
// antes); borrar, solo admin/owner o quien creó la hoja.
//
// La hoja actual es un documento colaborativo (Yjs, ver lib/collab/): en la app la
// escriben varias personas a la vez y no pasa por acá. `contentYdoc` es el estado y
// `content` el HTML derivado que leen los demás. Por eso el PATCH (que usan los
// agentes por MCP) no escribe la columna: reemplaza el texto del documento vivo.

// Se carga al usarse y no arriba: el stack colaborativo (tiptap) es ESM y app.js se
// importa en los tests de integración, que no lo pueden cargar (mismo criterio que
// eosNotes.controller.js). En producción index.js ya lo cargó al arrancar.
function collab() {
  return require('../../lib/collab/hocuspocusServer')
}

// Una hoja vacía que nadie tiene abierta hace este rato quedó de un "+ Nueva hoja"
// abandonado (se cerró la pestaña antes de escribir): se borra al listar, para que
// no tape a la anterior en el Resumen.
const STALE_BLANK_MS = 30 * 60 * 1000

const MAX_CONTENT_CHARS = 200_000

const ENTRY_INCLUDE = {
  createdBy:      { select: { id: true, name: true, avatar: true } },
  updatedBy:      { select: { id: true, name: true } },
  createdByAgent: { select: { id: true, label: true } },
  updatedByAgent: { select: { id: true, label: true } },
}
// El estado binario del documento nunca sale en el JSON.
const OMIT_YDOC = { contentYdoc: true }

function shapeEntry(req, entry, isCurrent) {
  return {
    ...entry,
    isCurrent,
    canDelete: isAdmin(req) || (entry.createdById != null && entry.createdById === req.user.userId),
  }
}

// El editor guarda HTML; un agente vía MCP puede mandar texto plano. Si no trae
// ninguna etiqueta, se arma en párrafos (escapado) para que se vea igual que lo
// escrito desde la app.
function toHtml(raw) {
  const text = String(raw).trim()
  if (!text || text === '<p></p>') return ''
  if (/<[a-z][\s\S]*>/i.test(text)) return text
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return text.split(/\n{2,}/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')
}

function readContent(body) {
  const { content } = body || {}
  if (typeof content !== 'string') {
    const err = new Error('content debe ser un string'); err.status = 400; throw err
  }
  if (content.length > MAX_CONTENT_CHARS) {
    const err = new Error('La hoja es demasiado larga'); err.status = 400; throw err
  }
  return toHtml(content)
}

// requireProjectAccess (router.param de projects.routes.js) ya resolvió el proyecto
// dentro del workspace y validó la privacidad.
async function resolveProject(req) {
  const projectId = req.project?.id ?? await resolveProjectId(req.params.id, req.workspace.id)
  if (!projectId) {
    const err = new Error('Proyecto no encontrado'); err.status = 404; throw err
  }
  await assertToggleEnabled(projectId, 'situationEnabled', 'Situación')
  return projectId
}

// Best-effort: cortar las conexiones de una hoja nunca hace fallar el pedido.
function closeDocQuietly(entryId) {
  try {
    collab().closeDoc(situationDocKey(entryId))
  } catch (err) {
    console.error('[situation] No se pudo cerrar el documento colaborativo:', err.message)
  }
}

function sendError(res, next, err) {
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message })
  next(err)
}

/** GET /api/projects/:id/situation — todas las hojas, la más nueva primero (= la actual). */
async function listEntries(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    let entries = await prisma.projectSituationEntry.findMany({
      where: { projectId }, orderBy: NEWEST_FIRST, include: ENTRY_INCLUDE, omit: OMIT_YDOC,
    })
    const stale = entries.filter(e => isBlankHtml(e.content)
      && Date.now() - new Date(e.updatedAt).getTime() > STALE_BLANK_MS
      && !collab().isDocOpen(situationDocKey(e.id)))
    if (stale.length) {
      const ids = stale.map(e => e.id)
      await prisma.projectSituationEntry.deleteMany({ where: { id: { in: ids }, projectId } })
      entries = entries.filter(e => !ids.includes(e.id))
    }
    res.json({ entries: entries.map((e, i) => shapeEntry(req, e, i === 0)) })
  } catch (err) { sendError(res, next, err) }
}

/**
 * POST /api/projects/:id/situation — hoja nueva; la que era actual pasa al historial.
 *
 * Desde la app la hoja nace vacía ("+ Nueva hoja"), porque el editor colaborativo
 * necesita la hoja creada para que se sumen los demás; si se cierra sin escribir, la
 * app la borra (y si no pudo, la limpia el listado, ver STALE_BLANK_MS). Si la actual
 * ya está vacía, se devuelve esa en vez de apilar otra (dos que apretaron a la vez).
 * Un agente siempre tiene que mandar contenido.
 */
async function createEntry(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const content = readContent(req.body)
    const agentId = requestAgentId(req)
    if (!content && agentId !== null) return res.status(400).json({ error: 'La hoja nueva no puede estar vacía' })

    const previous = await latestEntry(projectId)
    if (!content && previous && isBlankHtml(previous.content)) {
      const entry = await prisma.projectSituationEntry.findUnique({ where: { id: previous.id }, include: ENTRY_INCLUDE, omit: OMIT_YDOC })
      return res.json(shapeEntry(req, entry, true))
    }

    const userId = req.user.userId
    const agentName = requestAgentName(req)
    const entry = await prisma.projectSituationEntry.create({
      data: {
        projectId, content,
        createdById: userId, updatedById: userId,
        createdByAgentId: agentId, updatedByAgentId: agentId,
        createdByAgentName: agentName, updatedByAgentName: agentName,
      },
      include: ENTRY_INCLUDE,
      omit: OMIT_YDOC,
    })
    // Quien estaba escribiendo en la anterior queda desconectado: al reconectar,
    // docAccess lo rechaza porque ya no es la actual (sus últimos cambios se guardan).
    if (previous) closeDocQuietly(previous.id)
    res.status(201).json(shapeEntry(req, entry, true))
  } catch (err) { sendError(res, next, err) }
}

/** PATCH /api/projects/:id/situation/:entryId — edita la hoja actual (las anteriores son de solo lectura). */
async function updateEntry(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const entryId = Number(req.params.entryId)
    const content = readContent(req.body)

    const entry = await prisma.projectSituationEntry.findFirst({ where: { id: entryId, projectId }, select: { id: true } })
    if (!entry) return res.status(404).json({ error: 'Hoja no encontrada' })
    const latest = await latestEntry(projectId)
    if (latest.id !== entry.id) {
      return res.status(409).json({ error: 'Las hojas anteriores son de solo lectura: solo se puede editar la hoja actual' })
    }

    // Por el documento vivo y no contra la columna: si alguien la tiene abierta ve
    // el cambio en el acto, y su próximo guardado no lo pisa. El guardado registra
    // quién editó (ver el handler `situation` de lib/collab/docPersistence.js).
    await collab().replaceDocHtml(situationDocKey(entryId), {
      workspaceId: req.workspace.id,
      userId: req.user.userId,
      agentId: requestAgentId(req),
      agentName: requestAgentName(req),
    }, content)

    const updated = await prisma.projectSituationEntry.findUnique({ where: { id: entryId }, include: ENTRY_INCLUDE, omit: OMIT_YDOC })
    res.json(shapeEntry(req, updated, true))
  } catch (err) { sendError(res, next, err) }
}

/** DELETE /api/projects/:id/situation/:entryId — admin/owner o quien creó la hoja. */
async function deleteEntry(req, res, next) {
  try {
    const projectId = await resolveProject(req)
    const entryId = Number(req.params.entryId)
    const entry = await prisma.projectSituationEntry.findFirst({ where: { id: entryId, projectId }, select: { id: true, createdById: true } })
    if (!entry) return res.status(404).json({ error: 'Hoja no encontrada' })
    if (!shapeEntry(req, entry, false).canDelete) {
      return res.status(403).json({ error: 'Solo un admin o quien creó la hoja puede borrarla' })
    }
    await prisma.projectSituationEntry.delete({ where: { id: entryId } })
    closeDocQuietly(entryId)
    res.json({ ok: true })
  } catch (err) { sendError(res, next, err) }
}

module.exports = { listEntries, createEntry, updateEntry, deleteEntry, toHtml }
