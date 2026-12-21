// ─── ARCHIVOS DEL PROYECTO (repositorio tipo Drive) ─────────────────────────
// Igual que Accesos/Links/Info, visible y gestionable por cualquier miembro
// del workspace, no solo el equipo del proyecto (ProjectMember) o admins —
// es un reemplazo de un drive compartido de todo el equipo, no un recurso
// scopeado al equipo de un proyecto puntual.
//
// Los archivos van a Cloudflare R2 vía objectStorage.service.js, mismo patrón
// presign→PUT directo→confirm que usa Contenido (contentAssets.controller.js),
// pero sin whitelist de MIME por tipo: acá se acepta cualquier archivo salvo
// un denylist muy chico de tipos con riesgo real de XSS al servirse (html/svg).
const { randomUUID } = require('crypto')
const archiver = require('archiver')
const prisma = require('../../lib/prisma')
const objectStorage = require('../../services/objectStorage.service')
const { getEffectiveCategoryLimitMb } = require('../../lib/storageBudget')
const { detectImageType, validateImageUpload } = require('../../lib/imageType')
const { detectVideoType } = require('../../lib/mediaType')
const { detectDocumentType } = require('../../lib/documentType')
const { safeContentDisposition } = require('../../lib/contentDisposition')
const { resolveProjectId } = require('./_shared')
const { findOrCreateFolder } = require('../../lib/projectFileTree')
const { deleteUnreferencedObjects } = require('../../lib/sharedObjects')
const { resolveDirectUpload } = require('../../lib/directUpload')
const { extractText } = require('../../lib/documentText')
const { DANGEROUS_MIME_TYPES, isDangerousMime } = require('../../lib/dangerousMime')
const { buildTextSearchFilters } = require('../../lib/textSearch')

const MAX_FILE_BYTES = 500 * 1024 * 1024 // 500MB — un solo PUT sin reintento parcial; más grande necesitaría multiparte
// Alias histórico: mantenido para los callers que ya lo importan (ver abajo).
// El chequeo real SIEMPRE debe ir por isDangerousMime() — comparar contra este
// array a mano es case-sensitive y se evade con "TEXT/HTML"/"Image/Svg+Xml".
const DENIED_MIME = DANGEROUS_MIME_TYPES
const PRESIGN_EXPIRES_IN = 900 // 15 min (más margen que Contenido: archivos más pesados)
// Vida de las URLs firmadas de LECTURA (ver fileSignedUrl). La de preview es
// más larga porque un <video> revalida la firma en CADA Range request: si
// vence mientras alguien está mirando, el próximo seek falla. La de descarga
// solo tiene que durar hasta que el navegador abra la conexión.
const SIGNED_INLINE_EXPIRES_IN = 60 * 60   // 1 h
const SIGNED_DOWNLOAD_EXPIRES_IN = 15 * 60 // 15 min
// Las miniaturas las genera el browser (canvas → JPEG ~400px), así que pesan
// decenas de KB. El tope es holgado solo para cortar un payload absurdo: no es
// un archivo que el usuario elige, es uno que produce nuestro propio código.
const MAX_THUMB_BYTES = 2 * 1024 * 1024
const THUMB_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp']

// Qué tipos de archivo llevan miniatura propia (`posterKey`): los que el
// browser puede rasterizar sin ayuda del servidor. Espejo de `makeThumbnail`
// en el frontend — si acá entra un tipo nuevo, allá hay que saber dibujarlo.
function canHaveThumbnail(mimeType) {
  if (!mimeType) return false
  return mimeType.startsWith('image/') || mimeType.startsWith('video/') || mimeType === 'application/pdf'
}

// Una miniatura propia vive bajo files/<workspaceId>/thumbs/. Cualquier otro
// posterKey (el confirm viejo copiaba el objectKey de OTRO archivo) no se
// borra: borrar esa clave borraría el archivo de otra fila.
function ownedThumbKey(posterKey, workspaceId) {
  if (!posterKey || workspaceId == null) return null
  const prefix = `files/${workspaceId}/thumbs/`
  return posterKey.startsWith(prefix) ? posterKey : null
}
const PENDING_MAX_AGE_MS = 60 * 60 * 1000
const MAX_PENDING_PER_PROJECT = 5
const MAX_ZIP_ENTRIES = 2000 // tope de archivos por ZIP — protege memoria/tiempo del proceso
const MAX_ZIP_BYTES = 2 * 1024 * 1024 * 1024 // 2GB por descarga en lote

// Resuelve el proyecto dentro del workspace actual + chequea el toggle filesEnabled.
async function resolveFilesGuard(req) {
  const workspaceId = req.workspace.id
  const projectId = await resolveProjectId(req.params.id, workspaceId)
  if (!projectId) return { error: 'Proyecto no encontrado', status: 404 }
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { filesEnabled: true } })
  if (project?.filesEnabled === false) {
    return { error: 'La sección de Nube está deshabilitada para este workspace', status: 403 }
  }
  return { projectId, workspaceId }
}

function sanitizeName(name) {
  if (typeof name !== 'string') return null
  const clean = name.replace(/[/\\]/g, '').replace(/[\x00-\x1f]/g, '').trim()
  return clean ? clean.slice(0, 200) : null
}

function clampDim(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && n < 20000 ? Math.round(n) : null
}

// Vínculos con piezas de Contenido (ContentPieceFile) — opcional en el include
// de quien llama a shapeItem: si no se pidió (ej. el portal de cliente, que no
// necesita ni debe exponer esto), `f.contentLinks` viene undefined y
// shapeItem simplemente devuelve `contentPieces: []`.
const CONTENT_LINKS_INCLUDE = {
  contentLinks: {
    where:   { piece: { deletedAt: null } },
    include: { piece: { select: { id: true, title: true } } },
  },
}

// width/height llegan del cliente (imagen decodificada en el browser antes de subir)
// — nunca se confían para nada de seguridad, solo se acotan a rangos razonables.
//
// `url` solo se expone para imágenes de verdad (raster, renderizables en un
// <img>) — es un link público sin auth a R2 (mismo criterio de "no-adivinable
// = control de acceso" que SocialImage/ContentAsset), pensado para la
// miniatura de la grilla. PDF/video/el resto NO tienen link público: se ven o
// se descargan pidiendo primero una URL FIRMADA de vida corta por el endpoint
// autenticado /signed-url (ver fileSignedUrl), o por el proxy de /download
// donde los bytes tienen que pasar por nosotros (ZIP, portal de cliente).
function shapeItem(f) {
  const isImage = f.mimeType && f.mimeType.startsWith('image/')
  const isPreviewInBrowser = f.mimeType && (isImage || f.mimeType.startsWith('video/') || f.mimeType === 'application/pdf')
  return {
    id: f.id,
    type: f.type,
    name: f.name,
    status: f.status,
    mimeType: f.mimeType,
    sizeBytes: f.sizeBytes,
    width: f.width,
    height: f.height,
    url: f.type === 'file' && f.status === 'ready' && f.objectKey && isImage
      ? objectStorage.publicUrl(f.objectKey) : null,
    previewable: Boolean(f.type === 'file' && f.status === 'ready' && isPreviewInBrowser),
    posterUrl: f.posterKey ? objectStorage.publicUrl(f.posterKey) : null,
    uploadedBy: f.uploadedBy ? { id: f.uploadedBy.id, name: f.uploadedBy.name } : null,
    createdAt: f.createdAt,
    contentPieces: f.contentLinks ? f.contentLinks.map(l => ({ id: l.piece.id, title: l.piece.title })) : [],
    // Solo un booleano — el token en sí nunca viaja acá (ni al equipo ni al
    // portal de cliente, que reusa este mismo shapeItem): se obtiene únicamente
    // desde createPublicLink, que es quien lo genera/gestiona.
    isPublic: Boolean(f.publicToken),
  }
}

// Breadcrumb: sube por parentId hasta la raíz. Acotado — no debería haber más
// de un puñado de niveles de anidamiento en un repositorio de proyecto.
async function buildPath(folderId, projectId) {
  const path = []
  let cursor = folderId
  let guardLoop = 0
  while (cursor != null && guardLoop < 20) {
    const node = await prisma.projectFile.findFirst({
      where: { id: cursor, projectId }, select: { id: true, name: true, parentId: true },
    })
    if (!node) break
    path.unshift({ id: node.id, name: node.name })
    cursor = node.parentId
    guardLoop++
  }
  return path
}

/**
 * Cuota de storage del workspace (archivos ready + pending). 0 = ilimitado.
 * No cuenta las copias que comparten el objeto con un asset de Contenido
 * (`contentAssetId`): ese peso ya está en la cuota de Contenido.
 * Usa el override puntual del workspace si lo tiene (SuperAdmin → Workspaces),
 * si no el default global `projectFilesMaxMbPerWorkspace`.
 */
async function assertWithinQuota(workspaceId, extraBytes, db = prisma) {
  const limitMb = await getEffectiveCategoryLimitMb(workspaceId, 'projectFilesMaxMbOverride', 'projectFilesMaxMbPerWorkspace')
  if (!limitMb) return null
  const limitBytes = limitMb * 1024 * 1024
  const agg = await db.projectFile.aggregate({
    where: { workspaceId, type: 'file', status: { in: ['ready', 'pending'] }, contentAssetId: null },
    _sum: { sizeBytes: true },
  })
  const used = agg._sum.sizeBytes || 0
  if (used + extraBytes > limitBytes) {
    return `Se alcanzó el límite de almacenamiento del workspace (${limitMb} MB).`
  }
  return null
}

// Confirma un pending dentro de un lock del workspace. El presign reservó el
// tamaño que declaró el cliente (puede ser 1 byte); acá se suma la diferencia
// contra el HeadObject real, y dos confirmaciones del mismo workspace no
// pueden pasar las dos el tope.
async function commitFileReady(workspaceId, fileId, data, after) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`
    const current = await tx.projectFile.findFirst({
      where: { id: fileId, status: 'pending' },
      select: { id: true, sizeBytes: true },
    })
    if (!current) {
      const err = new Error('ALREADY_CONFIRMED')
      err.code = 'ALREADY_CONFIRMED'
      throw err
    }
    const extra = (data.sizeBytes || 0) - (current.sizeBytes || 0)
    if (extra > 0) {
      const quotaError = await assertWithinQuota(workspaceId, extra, tx)
      if (quotaError) {
        const err = new Error(quotaError)
        err.code = 'STORAGE_QUOTA_EXCEEDED'
        throw err
      }
    }
    const updated = await tx.projectFile.update({
      where: { id: fileId },
      data,
      include: { uploadedBy: { select: { id: true, name: true } } },
    })
    if (after) await after(tx)
    return updated
  })
}

/**
 * GET /api/projects/:id/files?parentId=
 * Lista carpetas + archivos de UN nivel (no recursivo) + breadcrumb. Solo
 * archivos 'ready' (oculta subidas pendientes/abandonadas de otras sesiones)
 * y nunca los que están en la papelera (deletedAt).
 */
async function listFiles(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    let parentId = null
    if (req.query.parentId) {
      parentId = Number(req.query.parentId)
      if (!Number.isInteger(parentId) || parentId <= 0) return res.status(400).json({ error: 'parentId inválido' })
      const parent = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, type: 'folder', deletedAt: null } })
      if (!parent) return res.status(404).json({ error: 'Carpeta no encontrada' })
    }

    const items = await prisma.projectFile.findMany({
      where: { projectId, parentId, deletedAt: null, OR: [{ type: 'folder' }, { type: 'file', status: 'ready' }] },
      include: { uploadedBy: { select: { id: true, name: true } }, ...CONTENT_LINKS_INCLUDE },
      orderBy: [{ type: 'desc' }, { name: 'asc' }], // 'folder' > 'file' alfabéticamente → carpetas primero
    })
    const path = parentId ? await buildPath(parentId, projectId) : []

    res.json({
      folders: items.filter(i => i.type === 'folder').map(shapeItem),
      files:   items.filter(i => i.type === 'file').map(shapeItem),
      path,
    })
  } catch (err) { next(err) }
}

/**
 * GET /api/projects/:id/files/search?q=
 * Buscador global del proyecto (no acotado a la carpeta actual): substring
 * case-insensitive sobre el nombre, cualquier nivel de anidamiento. Cada
 * resultado incluye su breadcrumb (`path`) para poder navegar directo a la
 * carpeta que lo contiene sin que el usuario tenga que buscarla a mano.
 */
async function searchFiles(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (!q) return res.json({ items: [] })

    const items = await prisma.projectFile.findMany({
      where: {
        projectId, deletedAt: null,
        AND: buildTextSearchFilters(q, 'name'),
        OR: [{ type: 'folder' }, { type: 'file', status: 'ready' }],
      },
      include: { uploadedBy: { select: { id: true, name: true } }, ...CONTENT_LINKS_INCLUDE },
      orderBy: { name: 'asc' },
      take: 50,
    })

    const shaped = []
    for (const f of items) {
      shaped.push({ ...shapeItem(f), path: f.parentId ? await buildPath(f.parentId, projectId) : [] })
    }
    res.json({ items: shaped })
  } catch (err) { next(err) }
}

/** POST /api/projects/:id/files/folders — { name, parentId? } */
async function createFolder(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId, workspaceId } = guard

    const name = sanitizeName(req.body?.name)
    if (!name) return res.status(400).json({ error: 'Nombre requerido' })

    const parentId = req.body?.parentId != null ? Number(req.body.parentId) : null
    if (parentId != null) {
      const parent = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, type: 'folder', deletedAt: null } })
      if (!parent) return res.status(404).json({ error: 'Carpeta destino no encontrada' })
    }

    const folder = await prisma.projectFile.create({
      data: { projectId, workspaceId, parentId, type: 'folder', name, uploadedById: req.user.userId },
    })
    res.status(201).json(shapeItem(folder))
  } catch (err) { next(err) }
}

/**
 * POST /api/projects/:id/files/presign — { name, mimeType, sizeBytes, parentId? }
 * Valida SIN ver los bytes (metadata declarada por el cliente); el tamaño y
 * tipo reales se verifican en confirmFile, sobre el objeto ya subido.
 */
async function presignFile(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId, workspaceId } = guard

    if (!objectStorage.isConfigured()) {
      return res.status(503).json({ error: 'La subida de archivos no está configurada en este workspace.', code: 'STORAGE_NOT_CONFIGURED' })
    }

    const name = sanitizeName(req.body?.name)
    if (!name) return res.status(400).json({ error: 'Nombre de archivo requerido' })

    const mimeType = typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
      ? req.body.mimeType.trim() : 'application/octet-stream'
    if (isDangerousMime(mimeType)) return res.status(400).json({ error: 'Este tipo de archivo no está permitido.' })

    const declaredSize = Number(req.body?.sizeBytes)
    if (!Number.isInteger(declaredSize) || declaredSize <= 0) return res.status(400).json({ error: 'sizeBytes inválido' })
    if (declaredSize > MAX_FILE_BYTES) {
      return res.status(413).json({ error: `El archivo supera el máximo permitido (${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB).` })
    }

    const parentId = req.body?.parentId != null ? Number(req.body.parentId) : null
    if (parentId != null) {
      const parent = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, type: 'folder', deletedAt: null } })
      if (!parent) return res.status(404).json({ error: 'Carpeta destino no encontrada' })
    }

    const pendingCount = await prisma.projectFile.count({
      where: { projectId, type: 'file', status: 'pending', createdAt: { gt: new Date(Date.now() - PENDING_MAX_AGE_MS) } },
    })
    if (pendingCount >= MAX_PENDING_PER_PROJECT) {
      // 429 + code: el frontend lo trata como "esperar turno" y reintenta solo.
      return res.status(429).json({ error: 'Hay demasiadas subidas en curso en este proyecto. Esperá a que terminen o reintentá en unos minutos.', code: 'TOO_MANY_PENDING' })
    }

    const quotaError = await assertWithinQuota(workspaceId, declaredSize)
    if (quotaError) return res.status(413).json({ error: quotaError, code: 'STORAGE_QUOTA_EXCEEDED' })

    const objectKey = objectStorage.buildKey(`files/${workspaceId}`, mimeType)

    const file = await prisma.projectFile.create({
      data: {
        projectId, workspaceId, parentId, type: 'file', status: 'pending',
        name, mimeType, objectKey, sizeBytes: declaredSize,
        uploadedById: req.user.userId,
      },
    })

    const uploadUrl = await objectStorage.presignPut(objectKey, mimeType, { expiresIn: PRESIGN_EXPIRES_IN })
    res.status(201).json({ fileId: file.id, uploadUrl, expiresIn: PRESIGN_EXPIRES_IN })
  } catch (err) { next(err) }
}

/**
 * DELETE /api/projects/:id/files/:fileId/pending
 * Descarta un upload que el cliente canceló o que falló antes de confirmar —
 * libera su lugar en MAX_PENDING_PER_PROJECT al instante en vez de esperar a
 * que venza (PENDING_MAX_AGE_MS). Solo quien lo inició y solo si sigue pending.
 */
async function abortUpload(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'pending', uploadedById: req.user.userId },
    })
    if (!file) return res.status(404).json({ error: 'Archivo no encontrado' })

    await objectStorage.deleteObject(file.objectKey)
    await prisma.projectFile.delete({ where: { id: file.id } })
    res.json({ deleted: true })
  } catch (err) { next(err) }
}

/**
 * POST /api/projects/:id/files/:fileId/confirm — { width?, height? }
 * Confirma un upload directo a R2: valida tamaño real sobre el objeto ya
 * subido. Si el mimeType declarado corresponde a un formato de imagen/video
 * conocido, corrige el mimeType con la firma real (best-effort); para el
 * resto (PDF, docx, zip, etc. — sin catálogo cerrado como en Contenido) se
 * confía en el declarado. Cualquier mismatch con el denylist borra el objeto.
 */
async function confirmFile(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId, workspaceId } = guard

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file' },
    })
    if (!file) return res.status(404).json({ error: 'Archivo no encontrado' })
    if (file.status !== 'pending') return res.status(409).json({ error: 'Este archivo ya fue confirmado.' })

    async function reject(status, error, code) {
      await objectStorage.deleteObject(file.objectKey)
      await prisma.projectFile.delete({ where: { id: file.id } })
      res.status(status).json(code ? { error, code } : { error })
    }

    const head = await objectStorage.headObject(file.objectKey)
    if (!head) return reject(400, 'No se encontró el archivo subido. Probá de nuevo.', 'UPLOAD_NOT_FOUND')
    if (head.size > MAX_FILE_BYTES) {
      return reject(413, `El archivo supera el máximo permitido (${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB).`)
    }

    let mimeType = file.mimeType
    const headerBuf = await objectStorage.getObjectHead(file.objectKey, 32)
    // PDF se corrige siempre por firma "%PDF" (sin ambigüedad, a diferencia de
    // docx que es un ZIP genérico) — así el preview inline funciona aunque el
    // navegador haya declarado un Content-Type distinto al subir (ej. algunos
    // navegadores/OS mandan application/octet-stream para ciertos PDFs).
    mimeType = detectImageType(headerBuf) || detectVideoType(headerBuf)
      || (detectDocumentType(headerBuf) === 'pdf' ? 'application/pdf' : null) || mimeType
    if (isDangerousMime(mimeType)) return reject(400, 'Este tipo de archivo no está permitido.')

    // La miniatura no entra por acá. Antes `posterFileId` copiaba el objectKey
    // de otro archivo ya listo, y al purgar este se borraba aquel del bucket.
    let updated
    try {
      updated = await commitFileReady(workspaceId, file.id, {
        status: 'ready',
        sizeBytes: head.size, // autoritativo, no lo declarado en el presign
        mimeType,
        width:  clampDim(req.body?.width),
        height: clampDim(req.body?.height),
        confirmedAt: new Date(),
      })
    } catch (err) {
      if (err.code === 'STORAGE_QUOTA_EXCEEDED') return reject(413, err.message, 'STORAGE_QUOTA_EXCEEDED')
      if (err.code === 'ALREADY_CONFIRMED') return res.status(409).json({ error: 'Este archivo ya fue confirmado.' })
      throw err
    }
    res.json(shapeItem(updated))
  } catch (err) { next(err) }
}

/**
 * PATCH /api/projects/:id/files/:itemId — { name?, parentId? }
 * Renombrar y/o mover, carpeta o archivo indistintamente.
 */
async function updateItem(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({ where: { id: Number(req.params.itemId), projectId, deletedAt: null } })
    if (!item) return res.status(404).json({ error: 'No encontrado' })

    const data = {}
    if (req.body?.name !== undefined) {
      const name = sanitizeName(req.body.name)
      if (!name) return res.status(400).json({ error: 'Nombre inválido' })
      data.name = name
    }

    if (req.body?.parentId !== undefined) {
      const parentId = req.body.parentId != null ? Number(req.body.parentId) : null
      if (parentId != null) {
        const target = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, type: 'folder', deletedAt: null } })
        if (!target) return res.status(404).json({ error: 'Carpeta destino no encontrada' })

        // Evita mover una carpeta dentro de sí misma o de una de sus propias subcarpetas.
        if (item.type === 'folder') {
          let cursor = parentId
          let guardLoop = 0
          while (cursor != null && guardLoop < 50) {
            if (cursor === item.id) {
              return res.status(400).json({ error: 'No se puede mover una carpeta dentro de sí misma o de una de sus subcarpetas' })
            }
            const node = await prisma.projectFile.findFirst({ where: { id: cursor, projectId }, select: { parentId: true } })
            cursor = node?.parentId ?? null
            guardLoop++
          }
        }
      }
      data.parentId = parentId
    }

    if (Object.keys(data).length === 0) return res.status(400).json({ error: 'Nada para actualizar' })

    const updated = await prisma.projectFile.update({
      where: { id: item.id },
      data,
      include: { uploadedBy: { select: { id: true, name: true } } },
    })
    res.json(shapeItem(updated))
  } catch (err) { next(err) }
}

// IDs de todo el subárbol de una carpeta (BFS por parentId), sin importar su
// estado de papelera actual — se usa para cascadear deletedAt (borrar/restaurar)
// a todo el contenido junto. Todo en JS, no una CTE recursiva — la profundidad
// esperada acá es baja, no vale la complejidad.
async function collectDescendantIds(rootId, projectId) {
  const ids = []
  let frontier = [rootId]
  let guardLoop = 0
  while (frontier.length > 0 && guardLoop < 1000) {
    const children = await prisma.projectFile.findMany({
      where: { projectId, parentId: { in: frontier } },
      select: { id: true },
    })
    ids.push(...children.map(c => c.id))
    frontier = children.map(c => c.id)
    guardLoop++
  }
  return ids
}

/**
 * DELETE /api/projects/:id/files/:itemId
 * Soft-delete (papelera), NO toca R2 todavía — mismo patrón que ContentPiece.
 * Al borrar una carpeta se cascadea el mismo deletedAt/deletedById a todo su
 * subárbol (si no, sus hijos quedarían "vivos" pero inalcanzables, ocultos
 * bajo un padre borrado). La limpieza semanal (cleanup.service.js) es quien
 * de verdad borra de R2 y de la DB, pasado projectFileTrashRetentionDays.
 */
async function deleteItem(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({ where: { id: Number(req.params.itemId), projectId, deletedAt: null } })
    if (!item) return res.status(404).json({ error: 'No encontrado' })

    const ids = item.type === 'folder' ? [item.id, ...(await collectDescendantIds(item.id, projectId))] : [item.id]
    await prisma.projectFile.updateMany({
      where: { id: { in: ids } },
      data:  { deletedAt: new Date(), deletedById: req.user.userId },
    })

    res.json({ deleted: true })
  } catch (err) { next(err) }
}

/**
 * GET /api/projects/:id/files/trash
 * Solo las "raíces" de cada subárbol borrado (padre no borrado, o sin padre)
 * — así una carpeta con 50 archivos aparece como UNA fila, no 51 (sus hijos
 * viajan implícitos: restaurar la raíz los restaura a todos).
 */
async function listTrash(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const items = await prisma.projectFile.findMany({
      where: {
        projectId, deletedAt: { not: null },
        OR: [{ parentId: null }, { parent: { deletedAt: null } }],
      },
      include: { deletedBy: { select: { id: true, name: true } } },
      orderBy: { deletedAt: 'desc' },
    })

    // Tamaño total de cada raíz: una carpeta no tiene sizeBytes propio, hay que
    // sumar los archivos de todo su subárbol borrado.
    const totalSizes = await Promise.all(items.map(async it => {
      if (it.type !== 'folder') return it.sizeBytes || 0
      const descendantIds = await collectDescendantIds(it.id, projectId)
      if (descendantIds.length === 0) return 0
      const agg = await prisma.projectFile.aggregate({
        where: { id: { in: descendantIds }, type: 'file' },
        _sum: { sizeBytes: true },
      })
      return agg._sum.sizeBytes || 0
    }))

    res.json({
      items: items.map((f, i) => ({
        id: f.id, type: f.type, name: f.name, mimeType: f.mimeType, sizeBytes: f.sizeBytes,
        totalSizeBytes: totalSizes[i],
        deletedAt: f.deletedAt,
        deletedBy: f.deletedBy ? { id: f.deletedBy.id, name: f.deletedBy.name } : null,
      })),
    })
  } catch (err) { next(err) }
}

/**
 * POST /api/projects/:id/files/:itemId/restore
 * Saca de la papelera (y cascadea a todo su subárbol, si es carpeta). Si el
 * padre sigue borrado (o ya no existe), restaura a la raíz del proyecto en
 * vez de dejarlo huérfano dentro de una carpeta todavía en la papelera.
 */
async function restoreItem(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({ where: { id: Number(req.params.itemId), projectId, deletedAt: { not: null } } })
    if (!item) return res.status(404).json({ error: 'No encontrado en la papelera' })

    let parentId = item.parentId
    if (parentId != null) {
      const parent = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, deletedAt: null } })
      if (!parent) parentId = null
    }

    const ids = item.type === 'folder' ? [item.id, ...(await collectDescendantIds(item.id, projectId))] : [item.id]
    await prisma.projectFile.updateMany({
      where: { id: { in: ids } },
      data:  { deletedAt: null, deletedById: null },
    })
    if (parentId !== item.parentId) {
      await prisma.projectFile.update({ where: { id: item.id }, data: { parentId } })
    }

    res.json({ restored: true })
  } catch (err) { next(err) }
}

/**
 * DELETE /api/projects/:id/files/:itemId/purge
 * Elimina definitivamente AHORA un ítem que ya está en la papelera — mismo
 * efecto que la limpieza semanal (cleanup.service.js `projectFilesTrash`),
 * disparado a mano en vez de esperar `projectFileTrashRetentionDays`.
 * Irreversible: borra los objetos de R2 primero, después las filas (la
 * cascada de Postgres se encarga del subárbol si es carpeta). Restringido a
 * admin/owner vía `workspaceAdminOnly` en la ruta — a diferencia del resto de
 * este controller (abierto a cualquier miembro), esto no tiene vuelta atrás.
 */
async function purgeItem(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({ where: { id: Number(req.params.itemId), projectId, deletedAt: { not: null } } })
    if (!item) return res.status(404).json({ error: 'No encontrado en la papelera' })

    const ids = item.type === 'folder' ? [item.id, ...(await collectDescendantIds(item.id, projectId))] : [item.id]
    const files = await prisma.projectFile.findMany({
      where:  { id: { in: ids }, type: 'file' },
      select: { objectKey: true, posterKey: true, sizeBytes: true, contentAssetId: true },
    })
    // Una copia que comparte el objeto con un asset de Contenido no libera nada:
    // el archivo sigue en la pieza.
    const freedBytes = files.reduce((sum, f) => sum + (f.contentAssetId ? 0 : (f.sizeBytes || 0)), 0)

    await prisma.projectFile.delete({ where: { id: item.id } }) // cascada del subárbol en DB
    // Después de las filas, y solo lo que nadie más usa (lib/sharedObjects.js).
    await deleteUnreferencedObjects(files.flatMap(f => [f.objectKey, f.posterKey]))

    res.json({ purged: true, freedBytes })
  } catch (err) { next(err) }
}

/**
 * POST /api/projects/:id/files/:itemId/public-link
 * Genera (o devuelve, si ya existe) un link público de solo lectura — para
 * una CARPETA cualquiera con el link navega/descarga su contenido y el de sus
 * subcarpetas; para un ARCHIVO suelto, ve/descarga solo ese archivo (sin
 * exponer el resto del proyecto). Mismo criterio "no-adivinable = control de
 * acceso" que Proposal.publicToken/MonthlyReport.token. Idempotente, así el
 * frontend puede llamarlo siempre al abrir el modal de "Compartir" sin
 * necesitar un GET aparte para saber si ya existía. Un archivo debe estar
 * `ready` (no tiene sentido compartir uno todavía subiéndose).
 */
async function createPublicLink(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({
      where: {
        id: Number(req.params.itemId), projectId, deletedAt: null,
        OR: [{ type: 'folder' }, { type: 'file', status: 'ready' }],
      },
    })
    if (!item) return res.status(404).json({ error: 'No encontrado' })

    let token = item.publicToken
    if (!token) {
      token = randomUUID()
      await prisma.projectFile.update({ where: { id: item.id }, data: { publicToken: token } })
    }
    res.json({ publicToken: token })
  } catch (err) { next(err) }
}

/**
 * DELETE /api/projects/:id/files/:itemId/public-link
 * Revoca el link (queda `null` — no hay historial de tokens viejos, mismo
 * criterio simple que el resto del repo). El link viejo deja de funcionar al
 * instante: publicFiles.controller.js resuelve la carpeta/archivo por el token.
 */
async function revokePublicLink(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const item = await prisma.projectFile.findFirst({ where: { id: Number(req.params.itemId), projectId, deletedAt: null } })
    if (!item) return res.status(404).json({ error: 'No encontrado' })

    if (item.publicToken) {
      await prisma.projectFile.update({ where: { id: item.id }, data: { publicToken: null } })
    }
    res.json({ revoked: true })
  } catch (err) { next(err) }
}

/**
 * POST /api/projects/:id/files/:fileId/thumbnail — multipart `thumbnail`
 * Guarda la miniatura que el browser generó para un archivo ya confirmado:
 * el primer frame de un video, la versión reducida de una imagen, o la primera
 * página de un PDF (ver `makeThumbnail` en projectFilesUpload.js). Persiste en
 * `ProjectFile.posterKey` y sale por `shapeItem` como `posterUrl`, que es lo
 * que pinta la grilla.
 *
 * El objeto va a R2 SIN crear una fila `ProjectFile` propia — a propósito. La
 * primera versión de esto resolvía el poster con un `posterFileId` apuntando a
 * otro `ProjectFile` (ver confirmFile), lo que dejaba un "poster.jpg" suelto y
 * visible en la carpeta del usuario; es el mismo problema que tiene hoy la
 * galería de Contenido. Acá la miniatura es un derivado interno del archivo,
 * no un archivo del repositorio: no se lista, no se mueve, no se descarga, y
 * sigue el ciclo de vida de su archivo sin código nuevo — `purgeItem` y la
 * limpieza de la papelera vencida (cleanup.service.js) ya borran de R2 tanto
 * `objectKey` como `posterKey` (`deleteItem` es soft-delete y no toca R2).
 *
 * Idempotente por diseño: re-subir reemplaza la miniatura anterior y borra el
 * objeto viejo. Eso es lo que permite regenerarla para los archivos que se
 * subieron antes de que esto existiera.
 *
 * Nota de cuota: al no ser una fila `ProjectFile`, estos bytes no entran en el
 * agregado de `assertWithinQuota`. Son decenas de KB por archivo frente a un
 * tope en MB, así que la subestimación es despreciable; si algún día hay que
 * contarlos, el lugar es el propio agregado, no una fila fantasma.
 */
async function uploadThumbnail(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId, workspaceId } = guard

    if (!objectStorage.isConfigured()) {
      return res.status(503).json({ error: 'El almacenamiento de archivos no está configurado en este workspace.', code: 'STORAGE_NOT_CONFIGURED' })
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: 'Falta la miniatura.' })
    if (req.file.buffer.length > MAX_THUMB_BYTES) return res.status(413).json({ error: 'La miniatura es demasiado grande.' })

    // Magic bytes, igual que cualquier otra imagen que entra al sistema — que
    // la haya generado nuestro propio frontend no la vuelve confiable.
    const check = validateImageUpload(req.file.buffer, THUMB_MIME_TYPES)
    if (!check.ok) return res.status(400).json({ error: check.error })

    // Imagen, video y PDF tienen miniatura; para el resto la grilla usa el
    // ícono por tipo y no hay nada que derivar. El PDF entró después que los
    // otros dos y no necesitó nada nuevo acá: lo único que cambia es quién
    // genera los píxeles del otro lado (pdf.js en vez de <img>/<video>), y
    // eso al endpoint le da igual — lo que recibe es un JPEG/PNG/WEBP que
    // valida por magic bytes como cualquier otro.
    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'ready', deletedAt: null },
      select: { id: true, mimeType: true, posterKey: true },
    })
    if (!file) return res.status(404).json({ error: 'Archivo no encontrado' })
    if (!canHaveThumbnail(file.mimeType)) return res.status(400).json({ error: 'Este tipo de archivo no lleva miniatura.' })

    const { key } = await objectStorage.putObject(req.file.buffer, check.mimeType, { prefix: `files/${workspaceId}/thumbs` })
    const previousKey = file.posterKey

    const updated = await prisma.projectFile.update({
      where: { id: file.id },
      data: { posterKey: key },
      include: { uploadedBy: { select: { id: true, name: true } }, ...CONTENT_LINKS_INCLUDE },
    })
    // Recién después de persistir la nueva: si el borrado falla queda un objeto
    // huérfano (lo barre cleanup), pero nunca una fila apuntando a algo borrado.
    // La anterior puede ser el póster que comparte con un asset de Contenido:
    // solo se borra si nadie más la usa (lib/sharedObjects.js).
    if (previousKey && previousKey !== key) {
      await deleteUnreferencedObjects([previousKey]).catch(() => {})
    }

    res.json(shapeItem(updated))
  } catch (err) { next(err) }
}

/**
 * Firma la URL de lectura de un archivo ya resuelto. Lo comparten los tres
 * endpoints de `signed-url` (equipo, portal de cliente y links públicos) para
 * que las expiraciones y la forma de la respuesta no se dupliquen.
 *
 * NO decide la política de seguridad: el caller resuelve si corresponde
 * `inline` (los controllers públicos, por ejemplo, lo niegan para tipos que el
 * navegador podría ejecutar — ver `isDangerousMime` en publicFiles).
 */
async function signedUrlForFile(file, { inline = false } = {}) {
  const expiresIn = inline ? SIGNED_INLINE_EXPIRES_IN : SIGNED_DOWNLOAD_EXPIRES_IN
  const url = await objectStorage.presignGet(file.objectKey, {
    expiresIn,
    filename: file.name,
    disposition: inline ? 'inline' : 'attachment',
    contentType: file.mimeType || undefined,
  })
  return { url, expiresIn }
}

/**
 * GET /api/projects/:id/files/:fileId/signed-url[?inline=1]
 * Devuelve una URL firmada de R2 de vida corta para bajar o reproducir el
 * archivo SIN pasar por nuestro backend. Es el camino rápido de los dos flujos
 * donde el proxy de `downloadFile` se siente lento:
 *
 *  - descarga (`attachment`): la baja el navegador él mismo — barra de progreso
 *    nativa, reanudable, y el archivo no queda entero en la RAM de la pestaña
 *    como pasa al pedirlo por XHR con `responseType: 'blob'`;
 *  - preview de video (`?inline=1`): el <video> habla directo con R2, que sirve
 *    `Range`, así arranca con los primeros bytes en vez de esperar a tener el
 *    archivo completo (que es lo que obliga a hacer un blob URL).
 *
 * Esto NO contradice el criterio de `shapeItem` ("video/PDF no tienen link
 * público"): no es `publicUrl` (sin vencimiento, solo imágenes, pensada para la
 * miniatura de la grilla) sino una firma que caduca y que se emite únicamente
 * después de pasar el mismo guard autenticado que `downloadFile`. Mismo
 * criterio que la descarga de assets de Contenido (contentAssets.controller.js).
 *
 * `downloadFile` sigue existiendo: es el camino para todo lo que necesita que
 * los bytes pasen por nosotros (el ZIP, que se arma al vuelo, y los controllers
 * del portal de cliente / links públicos, que replican su patrón).
 */
async function fileSignedUrl(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    if (!objectStorage.isConfigured()) {
      return res.status(503).json({ error: 'El almacenamiento de archivos no está configurado en este workspace.', code: 'STORAGE_NOT_CONFIGURED' })
    }

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'ready', deletedAt: null },
      select: { name: true, mimeType: true, objectKey: true },
    })
    if (!file || !file.objectKey) return res.status(404).json({ error: 'Archivo no encontrado' })

    res.json(await signedUrlForFile(file, { inline: req.query.inline === '1' }))
  } catch (err) { next(err) }
}

/**
 * GET /api/projects/:id/files/:fileId/download[?inline=1]
 * Autenticado (a diferencia del serve público de Contenido, pensado para el
 * portal de cliente) — por eso NO se puede resolver con un 302 a una URL
 * firmada de R2: el frontend pega a esta ruta vía fetch/XHR con el header
 * Authorization (no una navegación real de página), así que el redirect final
 * cross-origin queda sujeto al CORS del bucket, que no está configurado para
 * nuestro dominio. En cambio, hacemos *proxy* de los bytes: pedimos el stream
 * a R2 y lo mandamos tal cual por nuestra propia respuesta (mismo origen que
 * el resto de la API, ya con CORS resuelto). `?inline=1` sirve para que el
 * frontend lo use como <video>/<iframe> (blob con Content-Type real) en vez
 * de forzar "Guardar como" — en ambos casos el frontend lo pide como blob vía
 * JS, nunca como navegación de página, así que el header Content-Disposition
 * es solo informativo (no dispara nada por sí solo en ese flujo).
 *
 * La Nube del equipo ya NO usa esta ruta para descargar ni para previsualizar
 * video: pedir el archivo entero como blob antes de mostrar un frame (o antes
 * de que el navegador empiece a guardar) era justo lo que la hacía sentir
 * lenta, así que esos dos caminos pasaron a `fileSignedUrl`. Queda en uso para
 * el preview de PDF, los adjuntos de tareas, y como patrón replicado por los
 * controllers del portal de cliente y de los links públicos.
 */
async function downloadFile(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'ready', deletedAt: null },
    })
    if (!file || !file.objectKey) return res.status(404).json({ error: 'Archivo no encontrado' })

    const { body, contentLength } = await objectStorage.getObjectStream(file.objectKey)
    // `file.mimeType` (validado por magic bytes en confirmFile) es la fuente de
    // verdad — no lo que R2 tiene guardado como Content-Type del objeto, que es
    // solo lo que el navegador declaró al momento del PUT y puede estar mal
    // (ej. algunos navegadores mandan application/octet-stream para un PDF real,
    // lo que rompía el <iframe> de preview aunque el archivo fuera válido).
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream')
    if (contentLength != null) res.setHeader('Content-Length', contentLength)
    const type = req.query.inline === '1' ? 'inline' : 'attachment'
    res.setHeader('Content-Disposition', safeContentDisposition(file.name, { type }))
    body.on('error', next)
    body.pipe(res)
  } catch (err) { next(err) }
}

// Une una selección (archivos y/o carpetas) en una lista plana de entradas
// para el ZIP: { objectKey, sizeBytes, zipPath }. Una carpeta aporta todo su
// subárbol (recursivo, solo archivos 'ready') con su nombre como prefijo de
// carpeta dentro del ZIP; un archivo suelto va directo a la raíz del ZIP.
// `dedupe` evita que dos entradas terminen con el mismo path dentro del ZIP
// (ej. dos archivos sueltos con el mismo nombre — el modelo no exige nombres
// únicos por carpeta) agregando un sufijo " (2)" antes de la extensión.
async function collectZipEntries(itemIds, projectId) {
  const usedPaths = new Set()
  function dedupe(path) {
    if (!usedPaths.has(path)) { usedPaths.add(path); return path }
    const dot = path.lastIndexOf('.')
    const base = dot > 0 ? path.slice(0, dot) : path
    const ext = dot > 0 ? path.slice(dot) : ''
    let i = 2, candidate
    do { candidate = `${base} (${i})${ext}`; i++ } while (usedPaths.has(candidate))
    usedPaths.add(candidate)
    return candidate
  }

  const entries = []
  async function walkFolder(folderId, prefix) {
    const children = await prisma.projectFile.findMany({
      where: { projectId, parentId: folderId, deletedAt: null, OR: [{ type: 'folder' }, { type: 'file', status: 'ready' }] },
    })
    for (const child of children) {
      if (child.type === 'folder') await walkFolder(child.id, `${prefix}${child.name}/`)
      else if (child.objectKey) entries.push({ objectKey: child.objectKey, sizeBytes: child.sizeBytes || 0, zipPath: dedupe(`${prefix}${child.name}`) })
    }
  }

  const roots = await prisma.projectFile.findMany({
    where: { id: { in: itemIds }, projectId, deletedAt: null, OR: [{ type: 'folder' }, { type: 'file', status: 'ready' }] },
  })
  for (const root of roots) {
    if (root.type === 'folder') await walkFolder(root.id, `${root.name}/`)
    else if (root.objectKey) entries.push({ objectKey: root.objectKey, sizeBytes: root.sizeBytes || 0, zipPath: dedupe(root.name) })
  }
  return entries
}

/**
 * POST /api/projects/:id/files/download-zip — { ids: [itemId, ...] }
 * Descarga en lote: arma un .zip al vuelo (archiver) con los archivos
 * seleccionados y el contenido completo de las carpetas seleccionadas
 * (subcarpetas incluidas, aplanadas como rutas dentro del ZIP), y lo
 * *streamea* directo a la respuesta — nunca lo arma en memoria/disco. Cada
 * archivo se trae de R2 recién al momento de agregarlo al ZIP (mismo proxy
 * autenticado que `downloadFile`, nunca un link directo al bucket). Un
 * objeto faltante en R2 (huérfano) se omite en vez de tumbar todo el ZIP.
 */
async function downloadZip(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : []
    const ids = [...new Set(rawIds.map(Number).filter(n => Number.isInteger(n) && n > 0))]
    if (ids.length === 0) return res.status(400).json({ error: 'Nada seleccionado para descargar' })

    const entries = await collectZipEntries(ids, projectId)
    if (entries.length === 0) return res.status(404).json({ error: 'No se encontraron archivos para descargar' })
    if (entries.length > MAX_ZIP_ENTRIES) {
      return res.status(413).json({ error: `Se puede descargar hasta ${MAX_ZIP_ENTRIES} archivos por vez.` })
    }
    const totalBytes = entries.reduce((sum, e) => sum + e.sizeBytes, 0)
    if (totalBytes > MAX_ZIP_BYTES) {
      return res.status(413).json({ error: `La selección supera el máximo de ${Math.round(MAX_ZIP_BYTES / (1024 * 1024 * 1024))}GB para descargar de una vez.` })
    }

    // Nombre del .zip: si se seleccionó una sola carpeta, usa su nombre; si no,
    // uno genérico (la selección puede mezclar archivos y carpetas sueltas).
    let zipName = 'archivos.zip'
    if (ids.length === 1) {
      const only = await prisma.projectFile.findFirst({ where: { id: ids[0], projectId, type: 'folder', deletedAt: null }, select: { name: true } })
      if (only) zipName = `${only.name}.zip`
    }

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', safeContentDisposition(zipName, { type: 'attachment' }))

    const archive = archiver('zip', { zlib: { level: 6 } })
    archive.on('warning', () => {}) // entradas de advertencia (ej. stat de un stream) no deben tumbar el ZIP
    archive.on('error', err => {
      if (!res.headersSent) next(err)
      else res.destroy(err)
    })
    archive.pipe(res)

    for (const entry of entries) {
      try {
        const { body } = await objectStorage.getObjectStream(entry.objectKey)
        archive.append(body, { name: entry.zipPath })
      } catch {
        // objeto faltante/ilegible en R2 — se omite, el resto del ZIP sigue
      }
    }
    await archive.finalize()
  } catch (err) { next(err) }
}

/**
 * GET /api/projects/:id/files/:fileId/locate
 * Para el deep-link "🔗 Copiar enlace" de un archivo (ej. pegado en la
 * descripción de una tarea): dado solo el fileId, devuelve el archivo + el
 * breadcrumb de su carpeta contenedora, para que el frontend pueda navegar
 * directo a esa carpeta y abrirlo sin que quien pega el link tenga que saber
 * la ruta.
 */
async function locateFile(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'ready', deletedAt: null },
      include: { uploadedBy: { select: { id: true, name: true } } },
    })
    if (!file) return res.status(404).json({ error: 'Archivo no encontrado' })

    const path = file.parentId ? await buildPath(file.parentId, projectId) : []
    res.json({ file: shapeItem(file), parentId: file.parentId, path })
  } catch (err) { next(err) }
}

// ─── LECTURA Y ESCRITURA SIN BROWSER (agentes por MCP) ──────────────────────
// Un agente conectado por MCP no puede hacer el PUT presignado a R2 ni abrir
// un archivo en pantalla: un tool-call manda y recibe JSON. Estos dos
// endpoints son esa vía — subir pasando el contenido en el request, y leer un
// archivo como texto — sobre exactamente el mismo repositorio y las mismas
// validaciones que usa la app web (nada de un storage paralelo).

// Tope de lo que se devuelve como texto en un solo read: un archivo más grande
// se trunca (`truncated: true`) en vez de fallar — el que lee es un modelo con
// ventana de contexto finita, devolverle 10MB de texto no le sirve a nadie.
const MAX_READ_CHARS = 200_000
const MAX_READ_BYTES = 30 * 1024 * 1024 // más que esto no se baja a memoria para leerlo

// Tipos que se pueden devolver como texto plano tal cual (el resto necesita
// extracción — PDF/DOCX — o directamente no es legible — imágenes, video, zips).
const TEXTISH_MIME = /^text\/|^application\/(json|xml|x-yaml|yaml|javascript|sql|csv)$|\+xml$|\+json$/
const TEXTISH_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'log',
  'html', 'htm', 'svg', 'js', 'ts', 'css', 'sql', 'env', 'ini', 'conf',
])

/**
 * POST /api/projects/:id/files/direct
 * { name, content? | contentBase64? | url?, mimeType?, parentId?, folderPath? }
 *
 * Sube un archivo desde el servidor, sin el presign→PUT→confirm del browser.
 * La carpeta destino sale de `parentId` (una carpeta que ya existe) o de
 * `folderPath` ("Informes/2026": se crea sola, nivel por nivel, con el mismo
 * findOrCreateFolder que usan los adjuntos de tareas y el espejo de Contenido);
 * sin ninguno de los dos va a la raíz del proyecto. Mismas validaciones que el
 * flujo normal: MIME denylist por magic bytes, tope de tamaño y cuota del
 * workspace.
 */
async function directUpload(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId, workspaceId } = guard

    if (!objectStorage.isConfigured()) {
      return res.status(503).json({ error: 'La subida de archivos no está configurada en este workspace.', code: 'STORAGE_NOT_CONFIGURED' })
    }

    const name = sanitizeName(req.body?.name)
    if (!name) return res.status(400).json({ error: 'Nombre de archivo requerido' })

    let parentId = null
    if (req.body?.parentId != null) {
      parentId = Number(req.body.parentId)
      if (!Number.isInteger(parentId) || parentId <= 0) return res.status(400).json({ error: 'parentId inválido' })
      const parent = await prisma.projectFile.findFirst({ where: { id: parentId, projectId, type: 'folder', deletedAt: null } })
      if (!parent) return res.status(404).json({ error: 'Carpeta destino no encontrada' })
    }

    const { buffer, mimeType } = await resolveDirectUpload({ ...req.body, name })

    // folderPath se resuelve DESPUÉS de validar los bytes: si el archivo se
    // rechaza, no queda un árbol de carpetas vacías creado al pedo.
    if (typeof req.body?.folderPath === 'string' && req.body.folderPath.trim()) {
      const segments = req.body.folderPath.split('/').map(sanitizeName).filter(Boolean)
      if (segments.length > 10) return res.status(400).json({ error: 'folderPath demasiado profundo (máximo 10 niveles)' })
      for (const segment of segments) {
        parentId = await findOrCreateFolder(projectId, workspaceId, parentId, segment, req.user.userId)
      }
    }

    const quotaError = await assertWithinQuota(workspaceId, buffer.length)
    if (quotaError) return res.status(413).json({ error: quotaError, code: 'STORAGE_QUOTA_EXCEEDED' })

    const { key: objectKey } = await objectStorage.putObject(buffer, mimeType, { prefix: `files/${workspaceId}` })
    try {
      const created = await prisma.projectFile.create({
        data: {
          projectId, workspaceId, parentId, type: 'file', status: 'ready',
          name, mimeType, objectKey, sizeBytes: buffer.length,
          uploadedById: req.user.userId, confirmedAt: new Date(),
        },
        include: { uploadedBy: { select: { id: true, name: true } } },
      })
      res.status(201).json({ ...shapeItem(created), parentId, projectId })
    } catch (err) {
      await objectStorage.deleteObject(objectKey)
      throw err
    }
  } catch (err) {
    if (err.isOperational && err.status) {
      return res.status(err.status).json(err.code ? { error: err.message, code: err.code } : { error: err.message })
    }
    next(err)
  }
}

/**
 * GET /api/projects/:id/files/:fileId/content
 * Devuelve el contenido de un archivo como TEXTO (no los bytes: eso es
 * /download, que sirve para el browser). Texto plano/markdown/CSV/JSON salen
 * tal cual; PDF y DOCX pasan por la extracción de texto que ya usa el bot de
 * WhatsApp (lib/documentText.js). Lo que no es legible como texto (imágenes,
 * video, binarios) devuelve 415 con el link de descarga, en vez de basura.
 */
async function readFileContent(req, res, next) {
  try {
    const guard = await resolveFilesGuard(req)
    if (guard.error) return res.status(guard.status).json({ error: guard.error })
    const { projectId } = guard

    const file = await prisma.projectFile.findFirst({
      where: { id: Number(req.params.fileId), projectId, type: 'file', status: 'ready', deletedAt: null },
      include: { uploadedBy: { select: { id: true, name: true } } },
    })
    if (!file || !file.objectKey) return res.status(404).json({ error: 'Archivo no encontrado' })
    if (file.sizeBytes > MAX_READ_BYTES) {
      return res.status(413).json({ error: `El archivo es demasiado grande para leerlo como texto (${Math.round(MAX_READ_BYTES / (1024 * 1024))}MB máximo).` })
    }

    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : ''
    const mime = file.mimeType || ''
    const isPdf = mime === 'application/pdf' || ext === 'pdf'
    const isDocx = mime.includes('wordprocessingml') || ext === 'docx'
    const isText = TEXTISH_MIME.test(mime) || TEXTISH_EXT.has(ext)
    if (!isPdf && !isDocx && !isText) {
      return res.status(415).json({
        error: `No se puede leer "${file.name}" como texto (${mime || 'tipo desconocido'}). Descargalo desde la app si necesitás verlo.`,
        code: 'NOT_TEXT_READABLE',
      })
    }

    const { body } = await objectStorage.getObjectStream(file.objectKey)
    const chunks = []
    for await (const chunk of body) chunks.push(chunk)
    const buffer = Buffer.concat(chunks)

    let text
    if (isPdf || isDocx) {
      try {
        text = await extractText(buffer, isPdf ? 'pdf' : 'docx')
      } catch (err) {
        return res.status(422).json({ error: `No se pudo extraer el texto de "${file.name}": ${err.message}`, code: 'EXTRACTION_FAILED' })
      }
    } else {
      text = buffer.toString('utf8')
    }

    const full = (text || '').trim()
    const truncated = full.length > MAX_READ_CHARS
    res.json({
      file: shapeItem(file),
      path: file.parentId ? await buildPath(file.parentId, projectId) : [],
      format: isPdf ? 'pdf' : isDocx ? 'docx' : 'text',
      charCount: full.length,
      truncated,
      content: truncated ? full.slice(0, MAX_READ_CHARS) : full,
    })
  } catch (err) { next(err) }
}

module.exports = {
  listFiles,
  searchFiles,
  createFolder,
  presignFile,
  confirmFile,
  abortUpload,
  updateItem,
  deleteItem,
  listTrash,
  restoreItem,
  purgeItem,
  createPublicLink,
  revokePublicLink,
  uploadThumbnail,
  clampDim,
  signedUrlForFile,
  fileSignedUrl,
  downloadFile,
  downloadZip,
  locateFile,
  directUpload,
  readFileContent,
  // exportados para tests
  MAX_FILE_BYTES,
  DENIED_MIME,
  canHaveThumbnail,
  ownedThumbKey,
  // exportados para el controller de solo lectura del portal de cliente
  shapeItem,
  buildPath,
  // exportado para contentFileMirror.service.js (mismo criterio de nombre de carpeta)
  sanitizeName,
  // exportados para tasks/attachments.controller.js (mismo presign/confirm/cuota que Archivos)
  assertWithinQuota,
  commitFileReady,
  PRESIGN_EXPIRES_IN,
}
