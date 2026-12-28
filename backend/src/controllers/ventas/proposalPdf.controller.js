// PDF final de una propuesta: la versión que se terminó de armar por fuera de BlissTracker.
// Mientras está cargado, es lo que ve el cliente en el link público; el documento original
// (`doc`/`content`) queda guardado como referencia interna y vuelve a mostrarse si se quita.
const { randomUUID } = require('crypto')
const prisma = require('../../lib/prisma')
const objectStorage = require('../../services/objectStorage.service')
const { detectDocumentType } = require('../../lib/documentType')
const { sanitizePlans, serviceNamesOf } = require('../../lib/proposalPlans')
const { PROPOSAL_INCLUDE, logLeadEvent } = require('./_shared')

const PDF_MIME = 'application/pdf'
// La vista embebida dura más que la descarga: el visor del navegador pide el PDF por partes
// mientras se lee.
const INLINE_EXPIRES_IN = 60 * 60
const DOWNLOAD_EXPIRES_IN = 5 * 60

function badRequest(message, status = 400) {
  return Object.assign(new Error(message), { status, isOperational: true })
}

function assertStorage() {
  if (!objectStorage.isConfigured()) throw badRequest('El almacenamiento de archivos no está disponible.', 503)
}

function readPdf(file) {
  if (!file?.buffer?.length) throw badRequest('Elegí el PDF de la propuesta')
  if (detectDocumentType(file.buffer) !== 'pdf') throw badRequest('El archivo no es un PDF')
  return { buffer: file.buffer, name: (file.originalname || '').trim().slice(0, 200) || 'propuesta.pdf', size: file.buffer.length }
}

// El multipart manda los planes como texto JSON. undefined = no vinieron (quedan los guardados).
function readPlans(raw) {
  if (raw === undefined || raw === '') return undefined
  let plans
  try { plans = JSON.parse(raw) } catch { plans = null }
  if (!Array.isArray(plans)) throw badRequest('Planes inválidos')
  return sanitizePlans(plans)
}

function findProposal(req) {
  return prisma.proposal.findFirst({
    where: { id: Number(req.params.pid), workspaceId: req.workspace.id, leadId: Number(req.params.id) },
  })
}

// Sube el PDF y recién después escribe la fila; si la base falla, no deja el objeto huérfano.
async function storePdf({ pdf, workspaceId, userId }, write) {
  const { key } = await objectStorage.putObject(pdf.buffer, PDF_MIME, { prefix: `proposals/${workspaceId}` })
  try {
    return await write({ pdfKey: key, pdfName: pdf.name, pdfSize: pdf.size, pdfUploadedAt: new Date(), pdfUploadedById: userId })
  } catch (err) {
    await objectStorage.deleteObject(key)
    throw err
  }
}

async function pdfUrl(proposal, { inline }) {
  const expiresIn = inline ? INLINE_EXPIRES_IN : DOWNLOAD_EXPIRES_IN
  const url = await objectStorage.presignGet(proposal.pdfKey, {
    expiresIn, filename: proposal.pdfName, disposition: inline ? 'inline' : 'attachment', contentType: PDF_MIME,
  })
  return { url, expiresIn }
}

// POST /api/ventas/leads/:id/proposals/pdf — multipart: file, title?, plans? (JSON)
// Propuesta hecha 100% por fuera: nace confirmada, sin pasar por la IA ni gastar tokens.
async function createFromPdf(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const leadId = Number(req.params.id)
    const lead = await prisma.lead.findFirst({ where: { id: leadId, workspaceId }, select: { id: true } })
    if (!lead) return res.status(404).json({ error: 'Lead no encontrado' })

    const pdf = readPdf(req.file)
    const plans = readPlans(req.body.plans) || []
    assertStorage()

    const last = await prisma.proposal.findFirst({ where: { workspaceId, leadId }, orderBy: { version: 'desc' }, select: { version: true } })
    const version = (last?.version ?? 0) + 1
    const proposal = await storePdf({ pdf, workspaceId, userId }, pdfData => prisma.proposal.create({
      data: {
        workspaceId, leadId, version,
        title: req.body.title?.trim() || pdf.name.replace(/\.pdf$/i, '') || `Propuesta v${version}`,
        services: serviceNamesOf(plans),
        plans,
        ...pdfData,
        status: 'confirmed',
        publicToken: randomUUID(),
        createdById: userId,
      },
      ...PROPOSAL_INCLUDE,
    }))

    await logLeadEvent({
      workspaceId, leadId, userId, type: 'proposal_created',
      content: `cargó una propuesta en PDF (v${version})`, meta: { proposalId: proposal.id, source: 'pdf' },
    })
    res.status(201).json(proposal)
  } catch (err) { next(err) }
}

// PUT /api/ventas/leads/:id/proposals/:pid/pdf — multipart: file, title?, plans? (JSON)
// Carga (o reemplaza) el PDF final. La propuesta queda confirmada y el link público no cambia.
async function uploadPdf(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const existing = await findProposal(req)
    if (!existing) return res.status(404).json({ error: 'Propuesta no encontrada' })

    const pdf = readPdf(req.file)
    const plans = readPlans(req.body.plans)
    assertStorage()

    const proposal = await storePdf({ pdf, workspaceId, userId }, pdfData => prisma.proposal.update({
      where: { id: existing.id },
      data: {
        ...pdfData,
        status: 'confirmed',
        ...(req.body.title?.trim() ? { title: req.body.title.trim() } : {}),
        ...(plans ? { plans, services: serviceNamesOf(plans) } : {}),
      },
      ...PROPOSAL_INCLUDE,
    }))
    if (existing.pdfKey) await objectStorage.deleteObject(existing.pdfKey)

    await logLeadEvent({
      workspaceId, leadId: existing.leadId, userId, type: 'proposal_pdf_uploaded',
      content: `${existing.pdfKey ? 'reemplazó' : 'subió'} el PDF final de la propuesta (v${existing.version})`,
      meta: { proposalId: existing.id },
    })
    res.json(proposal)
  } catch (err) { next(err) }
}

// DELETE /api/ventas/leads/:id/proposals/:pid/pdf — el link público vuelve a mostrar la original.
async function removePdf(req, res, next) {
  try {
    const existing = await findProposal(req)
    if (!existing) return res.status(404).json({ error: 'Propuesta no encontrada' })
    if (!existing.pdfKey) return res.status(404).json({ error: 'Esta propuesta no tiene un PDF cargado' })
    if (!existing.doc && !existing.content) {
      return res.status(409).json({ error: 'Esta propuesta es solo el PDF: reemplazalo por otro o eliminá la propuesta.' })
    }

    const proposal = await prisma.proposal.update({
      where: { id: existing.id },
      data: { pdfKey: null, pdfName: null, pdfSize: null, pdfUploadedAt: null, pdfUploadedById: null },
      ...PROPOSAL_INCLUDE,
    })
    await objectStorage.deleteObject(existing.pdfKey)

    await logLeadEvent({
      workspaceId: req.workspace.id, leadId: existing.leadId, userId: req.user.userId, type: 'proposal_pdf_removed',
      content: `quitó el PDF final de la propuesta (v${existing.version})`, meta: { proposalId: existing.id },
    })
    res.json(proposal)
  } catch (err) { next(err) }
}

// GET /api/ventas/leads/:id/proposals/:pid/pdf[?inline=1] → { url, expiresIn }
async function getPdfUrl(req, res, next) {
  try {
    const proposal = await findProposal(req)
    if (!proposal?.pdfKey) return res.status(404).json({ error: 'Esta propuesta no tiene un PDF cargado' })
    assertStorage()
    res.json(await pdfUrl(proposal, { inline: req.query.inline === '1' }))
  } catch (err) { next(err) }
}

// GET /api/public/proposal/:token/pdf[?inline=1] → { url, expiresIn }. Sin auth, con el mismo
// gate que la propuesta pública: solo si está confirmada.
async function getPublicPdfUrl(req, res, next) {
  try {
    const proposal = await prisma.proposal.findUnique({
      where: { publicToken: req.params.token },
      select: { status: true, pdfKey: true, pdfName: true },
    })
    if (!proposal?.pdfKey || proposal.status !== 'confirmed') return res.status(404).json({ error: 'Propuesta no encontrada' })
    assertStorage()
    res.json(await pdfUrl(proposal, { inline: req.query.inline === '1' }))
  } catch (err) { next(err) }
}

module.exports = { createFromPdf, uploadPdf, removePdf, getPdfUrl, getPublicPdfUrl }
