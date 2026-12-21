/**
 * Abstracción de object storage (Cloudflare R2, S3-compatible).
 *
 * Único punto del código que conoce el SDK de S3. Si se cambia de proveedor en
 * el futuro, se toca solo este archivo. Sigue el patrón del repo (Stripe/Apify):
 * si las env vars no están configuradas, `isConfigured()` devuelve false y los
 * llamadores caen a su comportamiento legacy (guardar el blob en la DB).
 *
 * Env vars (todas requeridas para activar R2):
 *   R2_ACCOUNT_ID         — account id de Cloudflare (subdominio del endpoint)
 *   R2_ACCESS_KEY_ID      — credencial S3 del bucket (R2 API Token)
 *   R2_SECRET_ACCESS_KEY  — secret de la credencial S3
 *   R2_BUCKET             — nombre del bucket
 *   R2_PUBLIC_BASE        — URL pública base del bucket SIN slash final
 *                           (dominio propio recomendado, ej. https://cdn.blisstracker.app,
 *                            o el dominio r2.dev del bucket)
 */
const { randomUUID } = require('crypto')
const {
  S3Client,
  PutObjectCommand,
  CopyObjectCommand,
  DeleteObjectsCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const { safeContentDisposition } = require('../lib/contentDisposition')

const {
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET,
  R2_PUBLIC_BASE,
} = process.env

let _client = null

function isConfigured() {
  return Boolean(
    R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET && R2_PUBLIC_BASE
  )
}

function getClient() {
  if (_client) return _client
  if (!isConfigured()) throw new Error('Object storage (R2) no configurado')
  _client = new S3Client({
    region: 'auto',
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
    },
  })
  return _client
}

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg':  'jpg',
  'image/png':  'png',
  'image/webp': 'webp',
  'image/gif':  'gif',
  'video/mp4':       'mp4',
  'video/quicktime': 'mov',
  'video/webm':      'webm',
  // Audio y documentos (WhatsApp — ver whatsappMedia.service.js).
  'audio/ogg':    'ogg', // notas de voz de WhatsApp (Opus en contenedor OGG)
  'audio/mpeg':   'mp3',
  'audio/mp4':    'm4a',
  'audio/amr':    'amr',
  'audio/aac':    'aac',
  'application/pdf':    'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':   'docx',
  'application/vnd.ms-excel':                                                 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':        'xlsx',
  'text/plain': 'txt',
}

/** URL pública absoluta de un objeto a partir de su key. */
function publicUrl(key) {
  return `${R2_PUBLIC_BASE.replace(/\/$/, '')}/${key}`
}

/** True si la URL ya apunta a nuestro bucket público (idempotencia). */
function isPublicUrl(url) {
  return Boolean(R2_PUBLIC_BASE) && typeof url === 'string' && url.startsWith(R2_PUBLIC_BASE.replace(/\/$/, ''))
}

/**
 * Sube un buffer al bucket bajo `<prefix>/<uuid>.<ext>` y devuelve key + url + tamaño.
 * @param {Buffer} buffer
 * @param {string} mimeType
 * @param {object} opts
 * @param {string} opts.prefix — carpeta lógica dentro del bucket (default 'social')
 * @returns {Promise<{ key: string, url: string, size: number }>}
 */
async function putObject(buffer, mimeType, { prefix = 'social' } = {}) {
  const ext = EXT_BY_MIME[mimeType] || 'bin'
  const key = `${prefix}/${randomUUID()}.${ext}`
  await getClient().send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    Body: buffer,
    ContentType: mimeType,
    // Cache largo: las imágenes son inmutables (key única por subida).
    CacheControl: 'public, max-age=31536000, immutable',
  }))
  return { key, url: publicUrl(key), size: buffer.length }
}

/**
 * Borra objetos del bucket en lotes (la API de S3 acepta hasta 1000 por request).
 * No lanza: devuelve cuántos se borraron y loguea los fallos.
 * @param {string[]} keys
 * @returns {Promise<{ deleted: number }>}
 */
async function deleteObjects(keys) {
  const valid = (keys || []).filter(Boolean)
  if (valid.length === 0 || !isConfigured()) return { deleted: 0 }
  const client = getClient()
  let deleted = 0
  const BATCH = 1000
  for (let i = 0; i < valid.length; i += BATCH) {
    const slice = valid.slice(i, i + BATCH)
    try {
      const res = await client.send(new DeleteObjectsCommand({
        Bucket: R2_BUCKET,
        Delete: { Objects: slice.map(Key => ({ Key })), Quiet: true },
      }))
      deleted += slice.length - (res.Errors?.length || 0)
      if (res.Errors?.length) {
        console.warn(`[objectStorage] ${res.Errors.length} objeto(s) no se pudieron borrar:`, res.Errors.map(e => e.Key))
      }
    } catch (err) {
      console.warn('[objectStorage] Error borrando lote de objetos:', err.message)
    }
  }
  return { deleted }
}

/** Borra un solo objeto. No lanza — mismo criterio best-effort que deleteObjects. */
async function deleteObject(key) {
  if (!key || !isConfigured()) return
  try {
    await getClient().send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }))
  } catch (err) {
    console.warn('[objectStorage] Error borrando objeto:', key, err.message)
  }
}

/**
 * Borra TODOS los objetos bajo un prefijo, listándolos de a 1000 (el tope de
 * ListObjectsV2). Pensado para el borrado de un workspace, donde la carpeta
 * entera es basura: alcanza también objetos que ninguna fila de la base
 * recuerda (subidas `pending` que nunca se confirmaron, imágenes de Mailing,
 * que solo guardan la URL). El prefijo tiene que terminar en "/": sin la barra,
 * `files/1` también agarraría `files/12/...`, de otro workspace. No lanza —
 * mismo criterio best-effort que deleteObjects.
 * @param {string} prefix — ej. "files/12/"
 * @returns {Promise<{ deleted: number }>}
 */
async function deleteByPrefix(prefix) {
  if (!prefix || !prefix.endsWith('/') || prefix === '/') {
    throw new Error(`deleteByPrefix: prefijo inválido "${prefix}" (tiene que terminar en "/")`)
  }
  if (!isConfigured()) return { deleted: 0 }
  const client = getClient()
  let deleted = 0
  let ContinuationToken
  try {
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: R2_BUCKET, Prefix: prefix, ContinuationToken, MaxKeys: 1000,
      }))
      const keys = (page.Contents || []).map(o => o.Key)
      if (keys.length) deleted += (await deleteObjects(keys)).deleted
      ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (ContinuationToken)
  } catch (err) {
    console.warn(`[objectStorage] Error listando ${prefix}:`, err.message)
  }
  return { deleted }
}

/** Key nueva bajo un prefijo. El cliente NUNCA elige la key — evita path traversal / colisiones. */
function buildKey(prefix, mimeType) {
  const ext = EXT_BY_MIME[mimeType] || 'bin'
  return `${prefix}/${randomUUID()}.${ext}`
}

/**
 * Copia un objeto ya existente a una key nueva, dentro del mismo bucket — sin
 * bajar ni volver a subir bytes por nuestro servidor. Usado para "espejar" un
 * asset de Contenido en Archivos (ver contentFileMirror.service.js): cada lado
 * termina con su propio objeto independiente, así que borrar uno no afecta al
 * otro (nunca comparten key).
 */
async function copyObject(sourceKey, destKey) {
  await getClient().send(new CopyObjectCommand({
    Bucket: R2_BUCKET,
    CopySource: `${R2_BUCKET}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`,
    Key: destKey,
  }))
}

/**
 * URL firmada para que el navegador haga PUT directo al bucket (subida de
 * imagen/video sin pasar por nuestro backend). Firma solo Content-Type, no
 * Content-Length: firmar el length obliga a que el header que manda el browser
 * calce exacto con lo firmado, lo cual es frágil entre proveedores S3-compatibles.
 * El tope de tamaño se valida DESPUÉS con headObject(), sobre el objeto ya
 * subido — R2 no cobra ingress, así que el peor caso es ancho de banda
 * desperdiciado una vez, acotado por el expiry.
 */
async function presignPut(key, mimeType, { expiresIn = 600 } = {}) {
  const cmd = new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, ContentType: mimeType })
  return getSignedUrl(getClient(), cmd, { expiresIn })
}

/**
 * URL firmada de GET, de vida corta. Dos usos según `disposition`:
 *
 *  - `attachment` (default): fuerza descarga. `ResponseContentDisposition` le
 *    pide a R2 que ponga ese header en la respuesta. A diferencia de la URL
 *    pública (`publicUrl`), esto SÍ dispara un "Guardar archivo" en cualquier
 *    navegador/dispositivo — el atributo `download` de un <a> no alcanza cuando
 *    la respuesta final viene de un dominio distinto al de la página.
 *  - `inline`: para consumirla desde un <video>/<iframe>. A diferencia de
 *    servir los bytes nosotros (`getObjectStream`), acá el reproductor habla
 *    directo con R2, que soporta `Range` nativo: el video arranca con los
 *    primeros bytes y el seek no vuelve a bajar el archivo entero.
 *
 * `contentType` sobreescribe el Content-Type que R2 tenga guardado en el objeto
 * (que es solo lo que el navegador declaró al hacer el PUT, y puede estar mal)
 * con el que validamos por magic bytes — mismo criterio que downloadFile.
 */
async function presignGet(key, { expiresIn = 300, filename, disposition = 'attachment', contentType } = {}) {
  const cmd = new GetObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ...(filename ? { ResponseContentDisposition: safeContentDisposition(filename, { type: disposition }) } : {}),
    ...(contentType ? { ResponseContentType: contentType } : {}),
  })
  return getSignedUrl(getClient(), cmd, { expiresIn })
}

/**
 * Stream del objeto + su metadata, para servirlo *proxied* desde nuestro
 * backend en vez de un redirect 302 a una URL firmada. Necesario para rutas
 * AUTENTICADAS (ej. descarga/preview de Archivos): el frontend las pide vía
 * fetch/XHR con header Authorization, así que el redirect final a R2 lo sigue
 * el propio XHR (no una navegación real de página) y esa respuesta cross-origin
 * queda sujeta a CORS — que el bucket no tiene configurado para nuestro dominio.
 * Sirviendo los bytes nosotros mismos evitamos depender de la config de CORS
 * del bucket (nuestro CORS ya está resuelto para *.blisstracker.app).
 */
async function getObjectStream(key) {
  const res = await getClient().send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }))
  return { body: res.Body, contentType: res.ContentType, contentLength: res.ContentLength }
}

/**
 * Metadata real del objeto ya subido (tamaño y content-type que R2 registró).
 * Devuelve null si el objeto no existe (upload nunca confirmado/abandonado).
 */
async function headObject(key) {
  try {
    const res = await getClient().send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }))
    // etag: MD5 del contenido en objetos subidos en una sola parte (lo que hacemos
    // siempre); sirve para confirmar que dos objetos son el mismo archivo.
    return { size: res.ContentLength, contentType: res.ContentType, etag: res.ETag || null }
  } catch (err) {
    if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) return null
    throw err
  }
}

/**
 * Primeros `bytes` del objeto, vía ranged GET — para validar magic bytes sin
 * bajar el archivo completo (puede pesar hasta 150MB).
 */
async function getObjectHead(key, bytes = 32) {
  const res = await getClient().send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key, Range: `bytes=0-${bytes - 1}` }))
  const chunks = []
  for await (const chunk of res.Body) chunks.push(chunk)
  return Buffer.concat(chunks)
}

module.exports = {
  isConfigured, putObject, deleteObjects, deleteObject, deleteByPrefix, publicUrl, isPublicUrl,
  buildKey, copyObject, presignPut, presignGet, headObject, getObjectHead, getObjectStream,
}
