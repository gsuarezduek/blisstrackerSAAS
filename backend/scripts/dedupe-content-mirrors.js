/**
 * Unifica las copias de Contenido que ya están duplicadas en R2.
 *
 * Hasta dic 2026, cada archivo subido a una pieza se COPIABA a la Nube con
 * copyObject: dos objetos iguales, el doble de espacio. Desde entonces la copia
 * apunta al mismo objeto que el asset (ProjectFile.contentAssetId, ver
 * lib/sharedObjects.js). Este script pasa a ese modelo las copias viejas:
 *
 *   para cada ProjectFile `fromContent` sin `contentAssetId`, busca en su pieza un
 *   asset con el mismo tamaño y tipo, y confirma en R2 que los dos objetos son
 *   el mismo archivo (mismo ETag = mismo MD5). Si lo son, la fila de la Nube pasa
 *   a apuntar al objeto del asset y su copia vieja se borra de R2.
 *
 * Ante cualquier duda no toca nada: sin asset que coincida, con ETags distintos o
 * vacíos, o con el objeto del asset faltante, la copia queda como está. Si el que
 * falta es el objeto de la copia (archivo roto en la Nube) y el del asset existe,
 * la repara apuntándola al del asset.
 *
 * Uso:
 *   railway run node scripts/dedupe-content-mirrors.js          # DRY-RUN (no escribe)
 *   railway run node scripts/dedupe-content-mirrors.js --apply  # aplica
 */
const prisma = require('../src/lib/prisma')
const objectStorage = require('../src/services/objectStorage.service')
const { deleteUnreferencedObjects } = require('../src/lib/sharedObjects')

const fmt = b => `${(b / (1024 * 1024)).toFixed(1)} MB`

/**
 * @param {{ apply?: boolean, log?: Function }} [opts]
 * @returns {Promise<{ total: number, unified: number, repaired: number, freedBytes: number, skipped: object }>}
 */
async function dedupeContentMirrors({ apply = false, log = console.log } = {}) {
  const APPLY = apply
  if (!objectStorage.isConfigured()) throw new Error('R2 no está configurado en este entorno')
  const copies = await prisma.projectFile.findMany({
    where: { fromContent: true, contentAssetId: null, type: 'file', objectKey: { not: null }, sourcePieceId: { not: null } },
    select: { id: true, objectKey: true, posterKey: true, sizeBytes: true, mimeType: true, sourcePieceId: true },
    orderBy: { id: 'asc' },
  })
  log(`${APPLY ? 'APLICANDO' : 'DRY-RUN'} — ${copies.length} copias de Contenido sin unificar`)

  const claimed = new Set() // un asset se comparte con una sola copia
  const stats = { total: copies.length, unified: 0, repaired: 0, freedBytes: 0, skipped: {} }
  const skip = reason => { stats.skipped[reason] = (stats.skipped[reason] || 0) + 1 }

  for (const f of copies) {
    const assets = await prisma.contentAsset.findMany({
      where: {
        pieceId: f.sourcePieceId, status: 'ready', objectKey: { not: null },
        sizeBytes: f.sizeBytes, mimeType: f.mimeType, sharedFiles: { none: {} },
      },
      select: { id: true, objectKey: true, posterKey: true },
      orderBy: { id: 'asc' },
    })
    const free = assets.filter(a => !claimed.has(a.id) && a.objectKey !== f.objectKey)
    if (!free.length) { skip('sin asset que coincida en la pieza'); continue }

    const fileHead = await objectStorage.headObject(f.objectKey)
    let match = null, repair = false
    for (const a of free) {
      const assetHead = await objectStorage.headObject(a.objectKey)
      if (!assetHead) continue
      if (!fileHead) { match = a; repair = true; break }
      if (fileHead.etag && assetHead.etag && fileHead.etag === assetHead.etag && fileHead.size === assetHead.size) { match = a; break }
    }
    if (!match) { skip(fileHead ? 'contenido distinto o sin ETag' : 'faltan los dos objetos'); continue }
    claimed.add(match.id)

    const oldKeys = [f.objectKey]
    const posterKey = match.posterKey || f.posterKey
    if (f.posterKey && f.posterKey !== posterKey) oldKeys.push(f.posterKey)
    if (repair) stats.repaired++; else { stats.unified++; stats.freedBytes += fileHead.size || 0 }

    if (APPLY) {
      await prisma.projectFile.update({
        where: { id: f.id },
        data: { objectKey: match.objectKey, posterKey, contentAssetId: match.id },
      })
      await deleteUnreferencedObjects(oldKeys)
    }
  }

  log(`Unificadas: ${stats.unified} (${fmt(stats.freedBytes)} ${APPLY ? 'liberados' : 'a liberar'} en R2)`)
  log(`Reparadas (la copia no tenía objeto): ${stats.repaired}`)
  for (const [reason, n] of Object.entries(stats.skipped)) log(`Sin tocar — ${reason}: ${n}`)
  if (!APPLY) log('Nada escrito. Correr con --apply para aplicar.')
  return stats
}

module.exports = { dedupeContentMirrors }

if (require.main === module) {
  dedupeContentMirrors({ apply: process.argv.includes('--apply') })
    .catch(err => { console.error('ERROR', err.message); process.exitCode = 1 })
    .finally(() => prisma.$disconnect())
}
