/**
 * Qué objetos de R2 hay que borrar cuando se borra en duro un proyecto o un
 * workspace. La base se limpia sola por `onDelete: Cascade`, pero el cascade
 * de Postgres no llega a R2: sin esto, los bytes quedaban huérfanos para
 * siempre (seguían costando y ya no aparecían en ningún conteo de uso).
 *
 * Al agregar un modelo nuevo que guarde un objeto en R2, sumarlo acá: a
 * `collectProjectObjectKeys` si cuelga (en cascada) de un proyecto, y su
 * prefijo a `WORKSPACE_PREFIXES` si es nuevo.
 */
const prisma = require('../lib/prisma')
const objectStorage = require('./objectStorage.service')

/**
 * Prefijos con dueño workspace (`<prefijo>/<workspaceId>/...`). Las miniaturas
 * de la Nube viven bajo `files/<id>/thumbs` y los resúmenes de tarjeta bajo
 * `finance/<id>/card-statements`, así que caen en sus prefijos padre.
 * Fuera a propósito: `social/` (compartido entre workspaces, lo borra
 * `deleteWorkspaceImageObjects` por fila) y `avatars/` (es de la persona, que
 * sigue existiendo).
 */
const WORKSPACE_PREFIXES = ['files', 'content', 'chat', 'finance', 'whatsapp', 'whatsapp-bot-doc', 'mailing', 'proposals']

/**
 * Keys de R2 de todo lo que se va en cascada con un proyecto: la Nube (papelera
 * y subidas pendientes incluidas, con sus miniaturas), los assets de Contenido
 * los adjuntos del canal de Chat del proyecto y su WhatsApp (los adjuntos de
 * las conversaciones de sus números y los documentos del bot). Se juntan ANTES de borrar
 * (después las filas ya no están) y se borran DESPUÉS de que la transacción
 * confirme (si falla, el proyecto queda entero y con sus archivos).
 * @param {number} projectId
 * @returns {Promise<string[]>}
 */
async function collectProjectObjectKeys(projectId) {
  const [files, assets, chat, waMedia, botDocs] = await Promise.all([
    prisma.projectFile.findMany({ where: { projectId }, select: { objectKey: true, posterKey: true } }),
    prisma.contentAsset.findMany({ where: { piece: { projectId } }, select: { objectKey: true, posterKey: true } }),
    prisma.chatAttachment.findMany({ where: { message: { channel: { projectId } } }, select: { objectKey: true } }),
    prisma.whatsappMedia.findMany({ where: { message: { conversation: { account: { projectId } } } }, select: { objectKey: true } }),
    prisma.whatsappBotDocument.findMany({ where: { projectId }, select: { objectKey: true } }),
  ])
  const keys = []
  for (const r of [...files, ...assets]) keys.push(r.objectKey, r.posterKey)
  for (const r of [...chat, ...waMedia, ...botDocs]) keys.push(r.objectKey)
  return keys.filter(Boolean)
}

/**
 * Borra de R2 todo lo que el workspace tiene bajo sus prefijos propios. Va por
 * prefijo y no por fila para alcanzar también lo que la base no recuerda
 * (pendientes nunca confirmados, imágenes de Mailing). No lanza.
 * @param {number} workspaceId
 * @returns {Promise<{ deleted: number }>}
 */
async function purgeWorkspaceObjects(workspaceId) {
  const id = Number(workspaceId)
  if (!Number.isInteger(id) || id <= 0) throw new Error(`purgeWorkspaceObjects: workspaceId inválido (${workspaceId})`)
  let deleted = 0
  for (const prefix of WORKSPACE_PREFIXES) {
    deleted += (await objectStorage.deleteByPrefix(`${prefix}/${id}/`)).deleted
  }
  return { deleted }
}

module.exports = { collectProjectObjectKeys, purgeWorkspaceObjects, WORKSPACE_PREFIXES }
