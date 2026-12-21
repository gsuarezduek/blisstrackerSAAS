const prisma = require('./prisma')

// Situación de la cuenta: criterios compartidos entre el controller HTTP
// (projectSituation.controller.js) y el editor colaborativo (lib/collab/), para
// que "cuál es la hoja actual" y "qué es una hoja vacía" sean lo mismo en los dos.

// La hoja actual es la más nueva; el id desempata dos hojas del mismo instante.
const NEWEST_FIRST = [{ createdAt: 'desc' }, { id: 'desc' }]

function latestEntry(projectId) {
  return prisma.projectSituationEntry.findFirst({ where: { projectId }, orderBy: NEWEST_FIRST, select: { id: true, content: true } })
}

// Sin texto visible (el editor guarda "<p></p>" para un documento vacío).
function isBlankHtml(html) {
  return !html || !String(html).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
}

// Nombre del documento colaborativo de una hoja (ver lib/collab/docKeys.js).
const situationDocKey = entryId => `situation:${entryId}`

module.exports = { NEWEST_FIRST, latestEntry, isBlankHtml, situationDocKey }
