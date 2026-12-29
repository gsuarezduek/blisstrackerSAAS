const prisma = require('../../lib/prisma')
const { followupConfigOf, parseFollowupDays, MAX_FOLLOWUPS, MAX_FOLLOWUP_DAY } = require('../../lib/proposalFollowup')
const followup = require('../../services/proposalFollowup.service')
const { LEAD_DETAIL_INCLUDE } = require('./_shared')

// GET /api/ventas/proposal-followup → { enabled, days, hasTasksProject }
async function getConfig(req, res, next) {
  try {
    res.json({ ...followupConfigOf(req.workspace), hasTasksProject: !!req.workspace.salesTasksProjectId })
  } catch (err) { next(err) }
}

// PUT /api/ventas/proposal-followup  { enabled, days }  (admin)
// Prenderlo arranca el conteo hoy para los leads que ya están en Propuesta; apagarlo
// saca los seguimientos pendientes.
async function saveConfig(req, res, next) {
  try {
    const { enabled } = req.body
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Falta indicar si el seguimiento está activado' })
    const days = parseFollowupDays(req.body.days)
    if (!days) return res.status(400).json({ error: `Cargá entre 1 y ${MAX_FOLLOWUPS} seguimientos, con días enteros de 1 a ${MAX_FOLLOWUP_DAY}` })

    const config = { enabled, days }
    await prisma.workspace.update({ where: { id: req.workspace.id }, data: { salesProposalFollowup: config } })
    req.workspace.salesProposalFollowup = config // lo leen las funciones del servicio en este mismo pedido

    let result = { started: 0, withoutOwner: 0 }
    if (enabled) result = await followup.startExisting(req)
    else await followup.stopAll(req.workspace.id)

    res.json({ ...config, hasTasksProject: !!req.workspace.salesTasksProjectId, ...result })
  } catch (err) { next(err) }
}

// PATCH /api/ventas/leads/:id/followup  { replied }
// true = el cliente respondió (se corta); false = retomar, contando desde hoy.
async function setReplied(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const { replied } = req.body
    if (typeof replied !== 'boolean') return res.status(400).json({ error: 'Falta indicar si el cliente respondió' })

    const where = { id: Number(req.params.id), workspaceId }
    const lead = await prisma.lead.findFirst({ where })
    if (!lead) return res.status(404).json({ error: 'Lead no encontrado' })
    if (lead.status !== 'propuesta' || lead.archived) {
      return res.status(409).json({ error: 'El seguimiento es solo para leads en Propuesta sin archivar' })
    }

    if (replied) {
      await followup.markReplied({ workspaceId, leadId: lead.id, userId: req.user.userId })
    } else {
      if (!followupConfigOf(req.workspace).enabled) return res.status(409).json({ error: 'El seguimiento de propuestas está desactivado en Configuración' })
      if (!lead.ownerId) return res.status(400).json({ error: 'Asigná un responsable para hacer el seguimiento', code: 'OWNER_REQUIRED' })
      await followup.restart({ req, lead })
    }
    res.json(await prisma.lead.findFirst({ where, include: LEAD_DETAIL_INCLUDE }))
  } catch (err) { next(err) }
}

module.exports = { getConfig, saveConfig, setReplied }
