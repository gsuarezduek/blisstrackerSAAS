// Motor de edición colaborativa en tiempo real (Yjs + Hocuspocus) para las notas
// de reuniones. Corre sobre el MISMO httpServer/puerto que ya sirve Express y
// Socket.IO (backend/src/lib/socket.js) — no es un servicio nuevo a desplegar en
// Railway, solo una ruta de upgrade distinta (`/collab`) sobre el mismo proceso.
//
// Instancia única, sin adapter de Redis: el estado en memoria (Y.Docs activos,
// awareness/cursores) vive únicamente en el proceso que atendió la conexión —
// misma limitación ya documentada para `voiceRooms` en socket.js. Railway hoy
// corre un solo proceso backend, así que no es un problema nuevo; si en el
// futuro se escala a múltiples instancias, esto necesitaría `@hocuspocus/extension-redis`
// (no implementado ahora, deuda conocida y anotada).
const { Hocuspocus } = require('@hocuspocus/server')
const { WebSocketServer } = require('ws')
const Y = require('yjs')
const { resolveDocAccess } = require('./docAccess')
const { loadDoc, saveDoc, htmlToYdocBytes, appendHtmlToYdoc, replaceHtmlInYdoc } = require('./docPersistence')

const COLLAB_PATH = '/collab'

const hocuspocus = new Hocuspocus({
  debounce: 2000,
  maxDebounce: 10000,
  quiet: true,

  // Se dispara antes de crear/cargar el documento. `documentName` es el docKey
  // ("meeting:<id>" / "lead:<id>" / "situation:<id>" / "eosMeeting:<ws>:<week>"). Lanzar acá rechaza la
  // conexión — nadie sin permiso llega a ver el texto en vivo.
  //
  // El contexto tiene que viajar por el valor de RETORNO de este hook —
  // @hocuspocus/server lo fusiona a `hookPayload.context` leyendo lo que el
  // hook devuelve, no lo que mute sobre `data`. Asignar `data.context = ...`
  // sin `return` (como estaba antes) es un no-op para el resto de la conexión:
  // `onLoadDocument`/`onStoreDocument` recibían `context.workspaceId`
  // `undefined` siempre. Para `meeting`/`lead` eso pasaba desapercibido
  // (Prisma trata `workspaceId: undefined` como campo omitido en un `where`
  // simple — igual filtraba bien por `id`, que ya es único); para
  // `eosMeeting`/`scorecardNote`, que usan una unique key compuesta
  // `workspaceId_week`, Prisma exige el valor y tira
  // "Argument `workspaceId` is missing." — el crash real en `onLoadDocument`.
  async onAuthenticate(data) {
    try {
      const context = await resolveDocAccess(data.documentName, data.token)
      data.context = context
      return context
    } catch (err) {
      // El catch de @hocuspocus/server que envuelve este hook construye el
      // mensaje para el cliente con `error.reason` (no `error.message`) — un
      // `Error` común no tiene esa propiedad, así que sin esto el cliente
      // siempre recibe el fallback genérico "permission-denied" y ni acá ni
      // en los logs queda rastro de cuál validación de docAccess.js falló.
      console.error(`[collab] auth denegada para "${data.documentName}": ${err.message}`)
      err.reason = err.message
      throw err
    }
  },

  // Primera carga del documento en memoria (una vez por doc activo, no por
  // conexión). Reconstruye el Y.Doc desde el estado binario persistido, o —si
  // nunca se abrió en modo colaborativo pero ya tenía HTML de antes— lo convierte
  // una sola vez y persiste el resultado para no repetir la conversión.
  async onLoadDocument(data) {
    const { document, documentName, context } = data
    // Guardado en el propio Y.Doc (no en `context`, que es por-conexión) para que
    // onStoreDocument y el flush de shutdown sepan a qué workspace pertenece sin
    // depender de qué conexión disparó el guardado.
    document.workspaceId = context.workspaceId

    const row = await loadDoc(documentName, context.workspaceId)
    if (row?.notesYdoc) {
      Y.applyUpdate(document, row.notesYdoc)
    } else if (row?.notes) {
      Y.applyUpdate(document, htmlToYdocBytes(row.notes))
      await saveDoc(documentName, context.workspaceId, document)
    }
  },

  // Debounced (2s/máx 10s) — persiste el estado binario + el HTML derivado.
  async onStoreDocument(data) {
    // `context` es el de la conexión del último cambio (ver saveDoc).
    await saveDoc(data.documentName, data.document.workspaceId, data.document, data.context)
  },
})

let wss = null

// Engancha el `upgrade` del httpServer en `/collab`, sin pisar el que ya usa
// Socket.IO (cada listener de `upgrade` filtra por su propio path y no hace nada
// si no matchea — así conviven varios en el mismo servidor).
function initCollabServer(httpServer) {
  wss = new WebSocketServer({ noServer: true })
  httpServer.on('upgrade', (request, socket, head) => {
    let pathname
    try {
      pathname = new URL(request.url, 'http://localhost').pathname
    } catch {
      return
    }
    if (pathname !== COLLAB_PATH) return
    wss.handleUpgrade(request, socket, head, (ws) => {
      hocuspocus.handleConnection(ws, request)
    })
  })
}

// Fuerza a persistir cualquier documento con cambios pendientes (dentro de la
// ventana de debounce) antes de que Railway mate el proceso en un redeploy —
// mismo espíritu que el resto del cierre prolijo de backend/src/index.js.
async function shutdownCollabServer() {
  const docs = [...hocuspocus.documents.values()]
  await Promise.all(docs.map((document) => hocuspocus.storeDocumentHooks(document, {
    document,
    documentName: document.name,
    context: {},
    instance: hocuspocus,
    clientsCount: document.getConnectionsCount(),
    requestHeaders: {},
    requestParameters: new URLSearchParams(),
    socketId: 'shutdown',
  }, true)))
  // Ya guardado: se cortan las conexiones (si no, retienen el cierre del servidor HTTP).
  for (const client of wss?.clients ?? []) client.terminate()
  wss?.close()
}

// Escribe desde el servidor en un documento colaborativo: agrega `html` al final
// (ver appendHtmlToYdoc). Va por una conexión directa de Hocuspocus y no contra la
// DB porque el documento puede estar abierto: así quien lo tiene en pantalla ve
// el texto aparecer, y su próximo guardado no lo pisa. Si nadie lo tenía abierto,
// lo carga (onLoadDocument), agrega, guarda en el acto y lo descarga. No hay
// chequeo de permisos acá: lo hace el endpoint HTTP que llama a esto.
async function appendHtmlToDoc(documentName, workspaceId, html) {
  const conn = await hocuspocus.openDirectConnection(documentName, { workspaceId })
  let added = 0
  try {
    await conn.transact((document) => { added = appendHtmlToYdoc(document, html) })
  } finally {
    await conn.disconnect()
  }
  return added
}

// Reemplaza todo el contenido de un documento colaborativo (ver replaceHtmlInYdoc),
// por el mismo camino que appendHtmlToDoc. `context` lleva `workspaceId` y quién
// hace el cambio (`userId`, `agentId`, `agentName`), que llega a onStoreDocument.
// Sin chequeo de permisos: lo hace el endpoint HTTP que llama a esto.
async function replaceDocHtml(documentName, context, html) {
  const conn = await hocuspocus.openDirectConnection(documentName, context)
  try {
    await conn.transact((document) => { replaceHtmlInYdoc(document, html) })
  } finally {
    await conn.disconnect()
  }
}

// Corta las conexiones de un documento: quien lo tenga abierto reconecta y vuelve
// a pasar por onAuthenticate (ej. una hoja de la Situación que dejó de ser la
// actual, o que se borró). Lo pendiente de guardar se guarda al cerrar.
function closeDoc(documentName) {
  hocuspocus.closeConnections(documentName)
}

// ¿Alguien tiene el documento abierto en este proceso?
function isDocOpen(documentName) {
  return hocuspocus.documents.has(documentName)
}

module.exports = { initCollabServer, shutdownCollabServer, appendHtmlToDoc, replaceDocHtml, closeDoc, isDocOpen }
