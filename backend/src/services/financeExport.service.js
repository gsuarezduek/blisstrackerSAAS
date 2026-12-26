/**
 * Zip de facturas (Finanzas → Facturas → "Descargar").
 *
 * El zip lleva el PDF oficial de cada factura con CAE (Chromium, de a uno: la cola
 * de `pdfRenderer.service`) y sus adjuntos. Con hasta 200 facturas son minutos, y
 * antes era una sola request HTTP que se quedaba abierta todo ese tiempo: se cortaba
 * con cualquier deploy o corte de red, y la persona no sabía cuánto faltaba.
 *
 * Desde la auditoría 8.6 es un trabajo en segundo plano (`FinanceExportJob`):
 * `POST /invoices/download-zip` crea el trabajo y responde 202. El trabajo arma el zip
 * y lo sube a R2, la pantalla muestra el progreso y lo baja al terminar, y llega un
 * aviso a la campana (FINANCE_EXPORT) por si la persona se fue de la pantalla. El
 * zip vence a las 24 h (`purgeExpiredExports` borra el objeto y la fila). Si se corta
 * a mitad, `lib/staleJobs.js` lo marca como fallido. Sin R2 configurado (desarrollo),
 * el controller sigue armándolo en el momento, con el mismo `buildInvoicesZip`.
 */
const { PassThrough } = require('stream')
const archiver = require('archiver')
const prisma = require('../lib/prisma')
const objectStorage = require('./objectStorage.service')
const { emitTo } = require('../lib/socket')
const { renderInvoicePdf } = require('../controllers/finanzas/invoicePrint.controller')

const EXPORT_TTL_MS = 24 * 60 * 60 * 1000
const ZIP_NAME = 'facturas.zip'

const kindLabel = inv => inv.kind === 'credit_note' ? 'Nota de crédito' : inv.kind === 'debit_note' ? 'Nota de débito' : 'Factura'

function makeDedupe() {
  const used = new Set()
  return function dedupe(name) {
    if (!used.has(name)) { used.add(name); return name }
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    let i = 2, candidate
    do { candidate = `${base} (${i})${ext}`; i++ } while (used.has(candidate))
    used.add(candidate)
    return candidate
  }
}

/** Facturas del workspace con sus adjuntos listos (las borradas no entran). */
function loadInvoices(workspaceId, ids) {
  return prisma.financeInvoice.findMany({
    where: { id: { in: ids }, workspaceId, deletedAt: null },
    include: { attachments: { where: { deletedAt: null, status: 'ready' } } },
  })
}

/**
 * Renderiza los PDFs oficiales. Se generan ANTES de abrir el zip para poder dar un
 * error real si no salió ninguno, en vez de un .zip vacío sin pista de qué pasó.
 * `onProgress(done)` se llama después de cada factura.
 */
async function renderPdfEntries(invoices, slug, dedupe, onProgress = async () => {}) {
  const entries = []
  let done = 0
  for (const inv of invoices) {
    if (inv.cae) {
      try {
        const pdf = await renderInvoicePdf(inv.id, slug)
        entries.push({ name: dedupe(`${kindLabel(inv)} ${inv.number}.pdf`), buffer: pdf })
      } catch (err) {
        console.error(`[Finanzas] No se pudo generar el PDF de la factura ${inv.id} para el zip:`, err.message)
      }
    }
    done++
    await onProgress(done)
  }
  return entries
}

/** El error "no hay nada para bajar", o null si hay algo. */
function emptyZipError(invoices, pdfEntries) {
  const attachmentCount = invoices.reduce((s, inv) => s + inv.attachments.length, 0)
  if (pdfEntries.length > 0 || attachmentCount > 0) return null
  return invoices.some(inv => inv.cae)
    ? 'No se pudo generar el PDF oficial de ninguna factura seleccionada. Revisá en Configuración → Emisores que tenga cargada la dirección, los ingresos brutos y el inicio de actividades (hace falta para el PDF).'
    : 'Ninguna de las facturas seleccionadas tiene PDF oficial ni adjuntos para descargar.'
}

/** Escribe en `archive` los PDFs y los adjuntos de R2, y lo cierra. */
async function fillArchive(archive, invoices, pdfEntries, dedupe) {
  for (const entry of pdfEntries) archive.append(entry.buffer, { name: entry.name })
  for (const inv of invoices) {
    for (const att of inv.attachments) {
      try {
        const { body } = await objectStorage.getObjectStream(att.objectKey)
        archive.append(body, { name: dedupe(att.name) })
      } catch (err) {
        console.error(`[Finanzas] No se pudo leer el adjunto ${att.id} (factura ${inv.id}) de R2:`, err.message)
      }
    }
  }
  await archive.finalize()
}

/** El zip entero en memoria (para subirlo a R2). Hasta 200 PDFs de ~100 KB. */
async function zipToBuffer(invoices, pdfEntries, dedupe) {
  const archive = archiver('zip', { zlib: { level: 6 } })
  const sink = new PassThrough()
  const chunks = []
  sink.on('data', c => chunks.push(c))
  const finished = new Promise((resolve, reject) => {
    sink.on('end', resolve)
    archive.on('error', reject)
  })
  archive.on('warning', () => {})
  archive.pipe(sink)
  await fillArchive(archive, invoices, pdfEntries, dedupe)
  await finished
  return Buffer.concat(chunks)
}

function notify(job, message) {
  return prisma.notification.create({
    data: { userId: job.userId, workspaceId: job.workspaceId, type: 'FINANCE_EXPORT', message },
  }).then(() => emitTo(`user:${job.userId}`, 'notification:new', { type: 'FINANCE_EXPORT' }))
    .catch(err => console.error('[Finanzas] No se pudo avisar del zip:', err.message))
}

/** Corre un trabajo de zip. Nunca lanza: un error queda en la fila y en el aviso. */
async function runInvoiceExport(jobId) {
  const job = await prisma.financeExportJob.findUnique({ where: { id: jobId } })
  if (!job || job.status !== 'pending') return
  try {
    const workspace = await prisma.workspace.findUnique({ where: { id: job.workspaceId }, select: { slug: true } })
    await prisma.financeExportJob.update({ where: { id: jobId }, data: { status: 'running', done: 0 } })
    const invoices = await loadInvoices(job.workspaceId, job.invoiceIds)
    const dedupe = makeDedupe()
    // El progreso refresca `updatedAt`: el barrido de colgados no toca un zip que avanza.
    const pdfEntries = await renderPdfEntries(invoices, workspace?.slug, dedupe,
      done => prisma.financeExportJob.update({ where: { id: jobId }, data: { done } }).catch(() => {}))

    const empty = emptyZipError(invoices, pdfEntries)
    if (empty) throw Object.assign(new Error(empty), { userFacing: true })

    const buffer = await zipToBuffer(invoices, pdfEntries, dedupe)
    const { key, size } = await objectStorage.putObject(buffer, 'application/zip', { prefix: `finance/${job.workspaceId}/exports` })
    const skipped = invoices.filter(i => i.cae).length - pdfEntries.length
    await prisma.financeExportJob.update({
      where: { id: jobId },
      data: {
        status: 'completed', done: invoices.length, objectKey: key, fileSize: size, skipped,
        errorMsg: null, expiresAt: new Date(Date.now() + EXPORT_TTL_MS),
      },
    })
    const n = invoices.length
    await notify(job, `Ya está el zip de ${n} factura${n === 1 ? '' : 's'}${skipped ? ` (${skipped} sin PDF oficial)` : ''}. Se puede descargar durante 24 horas.`)
  } catch (err) {
    console.error(`[Finanzas] Falló el zip de facturas ${jobId}:`, err.message)
    const msg = err.userFacing ? err.message : 'No se pudo armar el zip. Probá de nuevo en un rato.'
    await prisma.financeExportJob.update({ where: { id: jobId }, data: { status: 'failed', errorMsg: msg } }).catch(() => {})
    await notify(job, `No se pudo armar el zip de facturas: ${msg}`)
  }
}

/** Borra los zips vencidos (el objeto de R2 primero, después la fila). */
async function purgeExpiredExports(now = new Date()) {
  const expired = await prisma.financeExportJob.findMany({
    where: { OR: [{ expiresAt: { lt: now } }, { status: 'failed', updatedAt: { lt: new Date(now.getTime() - EXPORT_TTL_MS) } }] },
    select: { id: true, objectKey: true },
    take: 500,
  })
  if (expired.length === 0) return 0
  const keys = expired.map(e => e.objectKey).filter(Boolean)
  if (keys.length) await objectStorage.deleteObjects(keys)
  await prisma.financeExportJob.deleteMany({ where: { id: { in: expired.map(e => e.id) } } })
  return expired.length
}

module.exports = {
  ZIP_NAME, EXPORT_TTL_MS,
  makeDedupe, loadInvoices, renderPdfEntries, emptyZipError, fillArchive,
  runInvoiceExport, purgeExpiredExports,
}
