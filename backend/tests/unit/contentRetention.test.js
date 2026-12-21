/**
 * Limpieza anual de Contenido (services/contentRetention.service.js): en enero se
 * avisa, 7 días antes se recuerda y el 1° de febrero se borran los archivos
 * subidos desde Contenido de las piezas de años anteriores — el de la pieza y su
 * copia en la Nube —, nunca lo subido directo a la Nube.
 */
jest.mock('../../src/lib/prisma', () => {
  const m = () => ({
    findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn(), findUnique: jest.fn(),
    create: jest.fn(), update: jest.fn(), upsert: jest.fn(), delete: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn(), updateMany: jest.fn(), createMany: jest.fn(), count: jest.fn().mockResolvedValue(0),
  })
  return {
    contentAsset: m(), projectFile: m(), contentPiece: m(), project: m(), workspace: m(),
    workspaceMember: m(), notification: m(), contentRetentionRun: m(), contentRetentionProject: m(),
    $transaction: jest.fn(async ops => ops),
  }
})
jest.mock('../../src/lib/sharedObjects', () => ({ deleteUnreferencedObjects: jest.fn().mockResolvedValue({ deleted: 0, kept: 0 }) }))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/email.service', () => ({ sendContentRetentionNoticeEmail: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { deleteUnreferencedObjects } = require('../../src/lib/sharedObjects')
const { sendContentRetentionNoticeEmail } = require('../../src/services/email.service')
const svc = require('../../src/services/contentRetention.service')

const MB = 1024 * 1024
const asset = (id, over = {}) => ({
  id, pieceId: 7, objectKey: `content/1/a${id}.jpg`, posterKey: null, sizeBytes: 10 * MB, mimeType: 'image/jpeg',
  fileName: `foto${id}.jpg`, createdAt: new Date('2026-03-10T15:00:00Z'),
  piece: { projectId: 5, title: 'Posteo marzo', scheduledDate: '2026-03-12' }, ...over,
})
const mirror = (id, over = {}) => ({
  id, projectId: 5, parentId: 90, objectKey: `files/1/f${id}.jpg`, posterKey: `files/1/thumbs/f${id}.webp`,
  sizeBytes: 10 * MB, mimeType: 'image/jpeg', name: `foto${id}.jpg`, createdAt: new Date('2026-03-10T15:00:00Z'),
  sourcePieceId: 7, sourcePiece: { title: 'Posteo marzo', scheduledDate: '2026-03-12' }, ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  prisma.contentAsset.findMany.mockResolvedValue([])
  prisma.projectFile.findMany.mockResolvedValue([])
  prisma.contentRetentionRun.findMany.mockResolvedValue([])
  prisma.workspace.findMany.mockResolvedValue([])
  prisma.project.findMany.mockResolvedValue([{ id: 5, name: 'Cliente A', active: true }])
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 3, user: { email: 'admin@x.com' } }])
})
afterEach(() => jest.restoreAllMocks())

describe('qué entra en la limpieza', () => {
  test('piezas con fecha anterior al 1° de enero; sin fecha, por la de subida; nunca links', async () => {
    await svc.collectCandidates(1, 2027)
    const where = prisma.contentAsset.findMany.mock.calls[0][0].where
    expect(where.kind).toEqual({ not: 'link' })
    const [byDate, byUpload] = where.AND[1].OR
    // El gte deja afuera un scheduledDate vacío, que como texto también es "menor".
    expect(byDate.piece.scheduledDate).toEqual({ gte: '1000-01-01', lt: '2027-01-01' })
    expect(byUpload.createdAt.lt).toEqual(new Date('2027-01-01T03:00:00.000Z'))
  })

  test('de la Nube, solo las copias del espejo (fromContent), nunca lo subido directo', async () => {
    await svc.collectCandidates(1, 2027, { projectId: 5 })
    const where = prisma.projectFile.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ workspaceId: 1, fromContent: true, type: 'file', projectId: 5 })
    // Copia cuya pieza ya no existe: cuenta su fecha de subida.
    expect(where.OR).toContainEqual({ sourcePieceId: null, createdAt: { lt: new Date('2027-01-01T03:00:00.000Z') } })
  })
})

describe('partes del ZIP', () => {
  test('la copia de la Nube no se repite si su original ya va en el ZIP', () => {
    const group = svc.groupByProject({ assets: [asset(1)], files: [mirror(11)] }).get(5)
    const parts = svc.buildParts(group)
    expect(parts).toHaveLength(1)
    expect(parts[0].items.map(i => i.kind)).toEqual(['asset'])
    // Pero el tamaño a borrar cuenta las dos copias.
    expect(group.bytes).toBe(20 * MB)
  })

  test('una copia cuyo original ya no está en la pieza sí va al ZIP', () => {
    const group = svc.groupByProject({ assets: [], files: [mirror(11)] }).get(5)
    expect(svc.buildParts(group)[0].items.map(i => i.kind)).toEqual(['file'])
  })

  test('parte cronológica de hasta 1 GB, con el rango de meses como etiqueta', () => {
    const big = 400 * MB
    const assets = ['2026-01-05', '2026-02-05', '2026-03-05', '2026-11-05'].map((d, i) =>
      asset(i + 1, { sizeBytes: big, piece: { projectId: 5, title: `P${i}`, scheduledDate: d } }))
    const parts = svc.buildParts(svc.groupByProject({ assets, files: [] }).get(5))
    expect(parts.map(p => p.items.length)).toEqual([2, 2])
    expect(parts.map(p => p.label)).toEqual(['Enero 2026 – Febrero 2026', 'Marzo 2026 – Noviembre 2026'])
  })

  test('una copia que comparte el objeto con el asset no suma tamaño ni cantidad, ni va dos veces al ZIP', () => {
    const group = svc.groupByProject({ assets: [asset(1)], files: [mirror(11, { contentAssetId: 1, objectKey: 'content/1/a1.jpg' })] }).get(5)
    expect(group.bytes).toBe(10 * MB)
    expect(group.count).toBe(1)
    expect(svc.buildParts(group)[0].items.map(i => i.kind)).toEqual(['asset'])
  })

  test('rutas "<Mes>/<Pieza>/<archivo>" sin repetir', () => {
    const items = [
      { month: '2026-03', pieceTitle: 'Posteo', name: 'foto.jpg' },
      { month: '2026-03', pieceTitle: 'Posteo', name: 'foto.jpg' },
    ]
    expect(svc.zipPaths(items).map(i => i.zipPath)).toEqual(['Marzo 2026/Posteo/foto.jpg', 'Marzo 2026/Posteo/foto (2).jpg'])
  })
})

describe('borrado de un proyecto', () => {
  test('borra la base (assets, copias, marca la pieza) y después R2, con las miniaturas', async () => {
    prisma.contentAsset.findMany.mockResolvedValue([asset(1, { posterKey: 'content/1/p1.jpg' })])
    prisma.projectFile.findMany.mockResolvedValue([mirror(11)])
    prisma.projectFile.findFirst.mockResolvedValue(null)

    const r = await svc.purgeProjectFiles({ workspaceId: 1, projectId: 5, year: 2027 })

    expect(r).toEqual({ bytes: 20 * MB, files: 2 })
    expect(prisma.contentAsset.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [1] }, workspaceId: 1 } })
    expect(prisma.projectFile.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [11] }, workspaceId: 1, fromContent: true } })
    expect(prisma.contentPiece.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: [7] }, workspaceId: 1 }, data: { assetsPurgedAt: expect.any(Date) },
    }))
    expect(deleteUnreferencedObjects).toHaveBeenCalledWith(
      ['content/1/a1.jpg', 'content/1/p1.jpg', 'files/1/f11.jpg', 'files/1/thumbs/f11.webp'])
    expect(prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(deleteUnreferencedObjects.mock.invocationCallOrder[0])
  })

  test('borra hacia arriba las carpetas del espejo que quedaron vacías, y frena en la primera con algo', async () => {
    prisma.projectFile.findMany.mockResolvedValue([mirror(11)])
    prisma.projectFile.findFirst.mockImplementation(async ({ where }) =>
      ({ 90: { id: 90, parentId: 80 }, 80: { id: 80, parentId: null } })[where.id] || null)
    prisma.projectFile.count.mockImplementation(async ({ where }) => (where.parentId === 80 ? 3 : 0))

    await svc.purgeProjectFiles({ workspaceId: 1, projectId: 5, year: 2027 })

    expect(prisma.projectFile.delete).toHaveBeenCalledWith({ where: { id: 90 } })
    expect(prisma.projectFile.delete).not.toHaveBeenCalledWith({ where: { id: 80 } })
  })

  test('sin nada para borrar no toca la base ni R2', async () => {
    const r = await svc.purgeProjectFiles({ workspaceId: 1, projectId: 5, year: 2027 })
    expect(r).toEqual({ bytes: 0, files: 0 })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(deleteUnreferencedObjects).not.toHaveBeenCalled()
  })
})

describe('cron diario', () => {
  const ws = { id: 1, name: 'Agencia', slug: 'agencia' }

  test('2 de enero: avisa con fecha de borrado 1° de febrero, por campana y mail', async () => {
    prisma.workspace.findMany.mockResolvedValue([ws])
    prisma.contentAsset.findMany.mockResolvedValue([asset(1)])
    prisma.contentRetentionRun.create.mockImplementation(async ({ data }) => ({ id: 9, ...data }))
    const now = new Date('2027-01-02T11:00:00Z')

    const s = await svc.runContentRetention(now)

    expect(s.noticed).toBe(1)
    // Solo workspaces que pueden entrar y que todavía no recibieron el aviso de este año.
    expect(prisma.workspace.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['trialing', 'active', 'past_due'] }, contentRetentionRuns: { none: { year: 2027 } },
    })
    expect(prisma.contentRetentionRun.create).toHaveBeenCalledWith({ data: {
      workspaceId: 1, year: 2027, noticeSentAt: now, purgeAfter: new Date('2027-02-01T03:00:00.000Z'),
    } })
    expect(prisma.notification.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ userId: 3, type: 'CONTENT_RETENTION' })] })
    const [emails, payload] = sendContentRetentionNoticeEmail.mock.calls[0]
    expect(emails).toEqual(['admin@x.com'])
    expect(payload).toMatchObject({ step: 'notice', dataYear: 2026, purgeDate: '1 de febrero', totalSize: '10 MB' })
    expect(payload.appUrl).toMatch(/agencia\..*\/preferences\?tab=global#limpieza-contenido$/)
  })

  test('aviso tardío (28 de enero): se borra 7 días después del aviso, no el 1° de febrero', async () => {
    prisma.workspace.findMany.mockResolvedValue([ws])
    prisma.contentAsset.findMany.mockResolvedValue([asset(1)])
    prisma.contentRetentionRun.create.mockImplementation(async ({ data }) => ({ id: 9, ...data }))
    const now = new Date('2027-01-28T11:00:00Z')

    await svc.runContentRetention(now)

    expect(prisma.contentRetentionRun.create.mock.calls[0][0].data.purgeAfter)
      .toEqual(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000))
  })

  test('workspace sin archivos viejos: no se avisa ni se crea la limpieza', async () => {
    prisma.workspace.findMany.mockResolvedValue([ws])
    await svc.runContentRetention(new Date('2027-01-02T11:00:00Z'))
    expect(prisma.contentRetentionRun.create).not.toHaveBeenCalled()
    expect(sendContentRetentionNoticeEmail).not.toHaveBeenCalled()
  })

  test('fuera de enero no se manda ningún aviso nuevo', async () => {
    await svc.runContentRetention(new Date('2027-03-02T11:00:00Z'))
    expect(prisma.workspace.findMany).not.toHaveBeenCalled()
  })

  test('el 31 de diciembre a la noche en Argentina todavía no es enero', async () => {
    await svc.runContentRetention(new Date('2027-01-01T02:00:00Z')) // 23:00 del 31/12 en Buenos Aires
    expect(prisma.workspace.findMany).not.toHaveBeenCalled()
  })

  test('1° de febrero: borra lo que quedó, cierra la limpieza y avisa solo por campana', async () => {
    const run = { id: 9, workspaceId: 1, year: 2027, purgeAfter: new Date('2027-02-01T03:00:00Z'), workspace: ws }
    prisma.contentRetentionRun.findMany.mockImplementation(async ({ where }) => (where.reminderSentAt === undefined ? [run] : []))
    prisma.contentAsset.findMany.mockResolvedValue([asset(1)])
    const now = new Date('2027-02-01T11:00:00Z')

    const s = await svc.runContentRetention(now)

    expect(s.purged).toBe(1)
    expect(prisma.contentAsset.deleteMany).toHaveBeenCalled()
    expect(prisma.contentRetentionProject.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { runId_projectId: { runId: 9, projectId: 5 } },
      create: expect.objectContaining({ purgedById: null, purgedFiles: 1, purgedBytes: BigInt(10 * MB) }),
    }))
    expect(prisma.contentRetentionRun.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { purgedAt: now } })
    expect(prisma.notification.createMany).toHaveBeenCalled()
    expect(sendContentRetentionNoticeEmail).not.toHaveBeenCalled()
  })

  test('recordatorio: 7 días antes, si el aviso salió hace más de 2 días', async () => {
    const run = { id: 9, workspaceId: 1, year: 2027, purgeAfter: new Date('2027-02-01T03:00:00Z'), workspace: ws }
    prisma.contentRetentionRun.findMany.mockImplementation(async ({ where }) => (where.reminderSentAt === null ? [run] : []))
    prisma.contentAsset.findMany.mockResolvedValue([asset(1)])
    const now = new Date('2027-01-25T11:00:00Z')

    const s = await svc.runContentRetention(now)

    const where = prisma.contentRetentionRun.findMany.mock.calls.find(c => c[0].where.reminderSentAt === null)[0].where
    expect(where.purgeAfter).toEqual({ gt: now, lte: new Date('2027-02-01T11:00:00Z') })
    expect(where.noticeSentAt).toEqual({ lte: new Date('2027-01-23T11:00:00Z') })
    expect(s.reminded).toBe(1)
    expect(sendContentRetentionNoticeEmail.mock.calls[0][1].step).toBe('reminder')
    expect(prisma.contentRetentionRun.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { reminderSentAt: now } })
  })
})

describe('textos del aviso', () => {
  const base = { dataYear: 2026, purgeAfter: new Date('2027-02-01T03:00:00Z'), bytes: 3.5 * 1024 * MB, files: 120 }

  test('aviso: fecha, tamaño y que la Nube directa no se toca', () => {
    const msg = svc.noticeMessage('notice', { ...base, now: new Date('2027-01-02T11:00:00Z') })
    expect(msg).toMatch(/^El 1 de febrero se borran .*piezas de 2026 y anteriores \(3,5 GB en 120 archivos\)/)
    expect(msg).toMatch(/directo a la Nube no se toca/)
  })

  test('recordatorio: días que quedan', () => {
    const msg = svc.noticeMessage('reminder', { ...base, now: new Date('2027-01-25T11:00:00Z') })
    expect(msg).toMatch(/^Quedan 7 días: el 1 de febrero/)
  })
})
