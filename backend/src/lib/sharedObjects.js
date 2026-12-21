/**
 * Objetos de R2 compartidos entre filas.
 *
 * Lo subido desde Contenido se guarda UNA vez en R2: el `ContentAsset` de la pieza
 * y su copia en la Nube (`ProjectFile` con `contentAssetId`) apuntan al mismo
 * `objectKey` y `posterKey`. Por eso borrar una fila ya no autoriza a borrar su
 * objeto: el otro lado puede seguir usándolo.
 *
 * Regla para todo borrado de `ProjectFile` o `ContentAsset`:
 *   1. juntar las keys de lo que se va a borrar,
 *   2. borrar (o actualizar) las filas,
 *   3. recién ahí `deleteUnreferencedObjects(keys)`, que borra de R2 solo las
 *      keys que ninguna fila sigue usando.
 * El orden importa: si se borrara R2 primero, el otro lado quedaría apuntando a un
 * objeto que ya no existe. Al revés, si algo falla entre 2 y 3 queda un objeto
 * huérfano (cuesta unos bytes), nunca una fila rota.
 *
 * Esto también cubre el caso viejo de la Nube que resolvía `ownedThumbKey`: una
 * miniatura que en realidad era el `objectKey` de OTRO archivo sigue referenciada
 * por ese archivo, así que no se borra.
 */
const prisma = require('./prisma')
const objectStorage = require('../services/objectStorage.service')

/**
 * Keys de la lista que alguna fila de la Nube o de Contenido sigue usando, como
 * archivo o como miniatura. Filas en la papelera incluidas: todavía se pueden
 * restaurar.
 * @param {string[]} keys
 * @returns {Promise<Set<string>>}
 */
async function referencedKeys(keys) {
  const uniq = [...new Set((keys || []).filter(Boolean))]
  if (!uniq.length) return new Set()
  const where = { OR: [{ objectKey: { in: uniq } }, { posterKey: { in: uniq } }] }
  const select = { objectKey: true, posterKey: true }
  const [files, assets] = await Promise.all([
    prisma.projectFile.findMany({ where, select }),
    prisma.contentAsset.findMany({ where, select }),
  ])
  const used = new Set()
  for (const r of [...files, ...assets]) {
    if (r.objectKey) used.add(r.objectKey)
    if (r.posterKey) used.add(r.posterKey)
  }
  return new Set(uniq.filter(k => used.has(k)))
}

/**
 * Borra de R2 las keys que ya no usa ninguna fila. Llamarla DESPUÉS de borrar o
 * actualizar las filas. No lanza (mismo criterio best-effort que deleteObjects).
 * @param {string[]} keys
 * @returns {Promise<{ deleted: number, kept: number }>}
 */
async function deleteUnreferencedObjects(keys) {
  const uniq = [...new Set((keys || []).filter(Boolean))]
  if (!uniq.length) return { deleted: 0, kept: 0 }
  let used
  try {
    used = await referencedKeys(uniq)
  } catch (err) {
    // Sin poder confirmar que nadie los usa, no se borra nada: un huérfano es
    // barato, un archivo roto no.
    console.warn('[sharedObjects] No se pudo verificar el uso de los objetos, no se borran:', err.message)
    return { deleted: 0, kept: uniq.length }
  }
  const toDelete = uniq.filter(k => !used.has(k))
  const res = await objectStorage.deleteObjects(toDelete)
  return { deleted: res?.deleted ?? 0, kept: used.size }
}

module.exports = { deleteUnreferencedObjects, referencedKeys }
