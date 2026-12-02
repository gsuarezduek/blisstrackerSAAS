// Retención de los datos de YouTube (services/youtubeRetention.service.js):
//  - desconectar programa el borrado a 6 días (< 7 de la política), sin estirar un
//    plazo ya programado, y nada si no hay datos;
//  - reconectar con la misma cuenta cancela; con otra cuenta borra ya;
//  - el borrado quita snapshots, log y SOLO la sección YouTube de los informes, e
//    invalida la caché del portal;
//  - cron diario: una caída se verifica contra Google antes de programar (un error
//    de red no programa nada), avisa a los admins, recuerda a los 14 días y 5 días
//    antes, y antes de borrar vuelve a probar (si volvió, cancela);
//  - refresco: actualiza títulos/miniaturas en snapshots e informes y quita los
//    videos que ya no existen.
jest.mock('../../src/lib/prisma', () => ({
  youTubeSnapshot:     { findFirst: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), update: jest.fn() },
  youTubeFollowerLog:  { findFirst: jest.fn(), deleteMany: jest.fn() },
  monthlyReport:       { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  projectClientPortal: { updateMany: jest.fn() },
  youTubeDataPurge:    { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() },
  projectIntegration:  { findMany: jest.fn(), findUnique: jest.fn() },
  project:             { findUnique: jest.fn() },
  workspaceMember:     { findMany: jest.fn() },
  notification:        { createMany: jest.fn() },
  $transaction:        jest.fn(ops => Promise.all(ops)),
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/tokenRefresh.service', () => ({ verifyAuthorization: jest.fn(), getValidAccessToken: jest.fn() }))
jest.mock('../../src/services/youtube.service', () => ({ fetchVideosByIds: jest.fn() }))
jest.mock('../../src/services/storageStats.service', () => ({
  ...jest.requireActual('../../src/services/storageStats.service'),
  deleteImagesIfUnreferenced: jest.fn().mockResolvedValue({ deleted: 0 }),
}))
jest.mock('../../src/services/email.service', () => ({ sendYouTubeDataNoticeEmail: jest.fn() }))
jest.mock('../../src/services/googleRevoke.service', () => ({ releaseGoogleConnections: jest.fn().mockResolvedValue({ revoked: 1 }) }))

const prisma = require('../../src/lib/prisma')
const { verifyAuthorization, getValidAccessToken } = require('../../src/services/tokenRefresh.service')
const { fetchVideosByIds } = require('../../src/services/youtube.service')
const { deleteImagesIfUnreferenced } = require('../../src/services/storageStats.service')
const { sendYouTubeDataNoticeEmail } = require('../../src/services/email.service')
const { releaseGoogleConnections } = require('../../src/services/googleRevoke.service')
const svc = require('../../src/services/youtubeRetention.service')

const NOW = new Date('2026-12-10T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const img = 'https://api.blisstracker.app/api/social-image/11111111-1111-4111-8111-111111111111'

function withData(yes = true) {
  prisma.youTubeSnapshot.findFirst.mockResolvedValue(yes ? { id: 1 } : null)
  prisma.youTubeFollowerLog.findFirst.mockResolvedValue(null)
  prisma.monthlyReport.findFirst.mockResolvedValue(null)
}

function emptyCron() {
  prisma.projectIntegration.findMany.mockResolvedValue([])
  prisma.youTubeSnapshot.findMany.mockResolvedValue([])
  prisma.youTubeDataPurge.findMany.mockResolvedValue([])
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers({ now: NOW.getTime(), doNotFake: ["nextTick", "setImmediate"] })
  prisma.$transaction.mockImplementation(ops => Promise.all(ops))
  prisma.youTubeDataPurge.findUnique.mockResolvedValue(null)
  prisma.youTubeDataPurge.create.mockImplementation(async ({ data }) => ({ id: 1, remindersSent: 0, createdAt: NOW, ...data }))
  prisma.youTubeDataPurge.update.mockImplementation(async ({ data }) => ({ id: 1, ...data }))
  prisma.project.findUnique.mockResolvedValue({ name: 'Acme', workspace: { name: 'Bliss', slug: 'bliss' } })
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 3, user: { email: 'admin@x.com' } }])
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { jest.useRealTimers(); console.log.mockRestore() })

describe('scheduleYouTubePurge', () => {
  it('desconectar: borra a los 6 días (antes del día 7 de la política) y guarda la cuenta', async () => {
    withData()
    const p = await svc.scheduleYouTubePurge({ projectId: 7, workspaceId: 1, reason: 'disconnected', accountId: 'sub-A', accountEmail: 'a@x.com' })
    expect(p.purgeAfter).toEqual(new Date(NOW.getTime() + 6 * DAY))
    expect(prisma.youTubeDataPurge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ projectId: 7, reason: 'disconnected', accountId: 'sub-A' }) })
  })

  it('sin datos guardados no programa nada', async () => {
    withData(false)
    await expect(svc.scheduleYouTubePurge({ projectId: 7, workspaceId: 1, reason: 'disconnected' })).resolves.toBeNull()
    expect(prisma.youTubeDataPurge.create).not.toHaveBeenCalled()
  })

  it('nunca estira un plazo ya programado', async () => {
    withData()
    const sooner = { projectId: 7, purgeAfter: new Date(NOW.getTime() + 2 * DAY) }
    prisma.youTubeDataPurge.findUnique.mockResolvedValue(sooner)
    await expect(svc.scheduleYouTubePurge({ projectId: 7, workspaceId: 1, reason: 'expired' })).resolves.toBe(sooner)
    expect(prisma.youTubeDataPurge.update).not.toHaveBeenCalled()
  })
})

describe('onYouTubeConnected', () => {
  it('misma cuenta → cancela, no se borra nada', async () => {
    prisma.youTubeDataPurge.findUnique.mockResolvedValue({ projectId: 7, accountId: 'sub-A' })
    await expect(svc.onYouTubeConnected({ projectId: 7, workspaceId: 1, accountId: 'sub-A' })).resolves.toBe('cancelled')
    expect(prisma.youTubeSnapshot.deleteMany).not.toHaveBeenCalled()
  })

  it('cuenta anterior desconocida → cancela (mejor no borrar de más)', async () => {
    prisma.youTubeDataPurge.findUnique.mockResolvedValue({ projectId: 7, accountId: null })
    await expect(svc.onYouTubeConnected({ projectId: 7, workspaceId: 1, accountId: 'sub-B' })).resolves.toBe('cancelled')
  })

  it('otra cuenta (otro canal) → borra los datos del anterior ya', async () => {
    prisma.youTubeDataPurge.findUnique.mockResolvedValue({ projectId: 7, accountId: 'sub-A' })
    prisma.youTubeSnapshot.findMany.mockResolvedValue([])
    prisma.monthlyReport.findMany.mockResolvedValue([])
    await expect(svc.onYouTubeConnected({ projectId: 7, workspaceId: 1, accountId: 'sub-B' })).resolves.toBe('purged')
    expect(prisma.youTubeSnapshot.deleteMany).toHaveBeenCalledWith({ where: { projectId: 7 } })
  })
})

describe('purgeYouTubeData', () => {
  it('borra snapshots y log, quita SOLO la sección YouTube de los informes e invalida el portal', async () => {
    prisma.youTubeSnapshot.findMany.mockResolvedValue([{ topVideos: JSON.stringify([{ id: 'v1', coverUrl: img }]) }])
    prisma.monthlyReport.findMany.mockResolvedValue([{
      id: 50, dataCache: JSON.stringify({ project: { id: 7 }, sections: { analytics: { sessions: 10 }, youtube: { subscriberCount: 5, topVideos: [] } } }),
    }])

    const imageIds = await svc.purgeYouTubeData({ projectId: 7, workspaceId: 1 })

    expect(imageIds).toEqual(['11111111-1111-4111-8111-111111111111'])
    expect(prisma.youTubeSnapshot.deleteMany).toHaveBeenCalledWith({ where: { projectId: 7 } })
    expect(prisma.youTubeFollowerLog.deleteMany).toHaveBeenCalledWith({ where: { projectId: 7 } })
    const saved = JSON.parse(prisma.monthlyReport.update.mock.calls[0][0].data.dataCache)
    expect(saved.sections).toEqual({ analytics: { sessions: 10 }, youtube: null })
    expect(prisma.projectClientPortal.updateMany).toHaveBeenCalledWith({ where: { projectId: 7 }, data: { liveDataCache: null, liveDataCachedAt: null } })
    expect(prisma.youTubeDataPurge.deleteMany).toHaveBeenCalledWith({ where: { projectId: 7 } })
  })
})

describe('runYouTubeRetention (cron diario)', () => {
  it('conexión caída que Google confirma revocada: programa a 28 días y avisa a los admins (campana + mail)', async () => {
    emptyCron()
    withData()
    prisma.projectIntegration.findMany.mockResolvedValue([{ id: 9, projectId: 7, workspaceId: 1, status: 'expired', accountId: 'sub-A' }])
    verifyAuthorization.mockResolvedValue('revoked')

    const r = await svc.runYouTubeRetention()

    expect(r.scheduled).toBe(1)
    expect(prisma.youTubeDataPurge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reason: 'expired', purgeAfter: new Date(NOW.getTime() + 28 * DAY) }) })
    expect(prisma.notification.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ userId: 3, projectId: 7, type: 'YOUTUBE_DATA', message: expect.stringMatching(/Reconectala antes del/) })] })
    expect(sendYouTubeDataNoticeEmail).toHaveBeenCalledWith(['admin@x.com'], expect.objectContaining({ projectName: 'Acme' }), 1)
  })

  it('verifica cada día las activas sin chequeo reciente (detecta revocaciones hechas desde Google)', async () => {
    emptyCron()
    prisma.projectIntegration.findMany.mockResolvedValueOnce([{ id: 9, projectId: 7, status: 'active' }]).mockResolvedValue([])
    verifyAuthorization.mockResolvedValue('ok')
    await svc.runYouTubeRetention()
    expect(prisma.projectIntegration.findMany.mock.calls[0][0]).toEqual({ where: {
      type: 'google_youtube', status: 'active',
      OR: [{ lastAuthCheckAt: null }, { lastAuthCheckAt: { lt: new Date(NOW.getTime() - 20 * 3600e3) } }],
    } })
    expect(verifyAuthorization).toHaveBeenCalledWith({ id: 9, projectId: 7, status: 'active' })
  })

  it('si Google no contesta (error de red) no programa nada: un corte no cuenta como caída', async () => {
    emptyCron()
    prisma.projectIntegration.findMany.mockResolvedValue([{ id: 9, projectId: 7, workspaceId: 1, status: 'expired' }])
    verifyAuthorization.mockResolvedValue('error')
    await svc.runYouTubeRetention()
    expect(prisma.youTubeDataPurge.create).not.toHaveBeenCalled()
  })

  it('métricas sin integración (desconectadas antes de esto): programa como huérfanas a 28 días', async () => {
    emptyCron()
    withData()
    prisma.youTubeSnapshot.findMany.mockResolvedValue([{ projectId: 7, workspaceId: 1 }])
    prisma.projectIntegration.findUnique.mockResolvedValue(null)
    await svc.runYouTubeRetention()
    expect(prisma.youTubeDataPurge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ projectId: 7, reason: 'orphan' }) })
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toMatch(/ningún canal conectado/)
  })

  it('segundo aviso a los 14 días y último 5 días antes ("Quedan N días")', async () => {
    emptyCron()
    const created = new Date(NOW.getTime() - 15 * DAY)
    prisma.youTubeDataPurge.findMany
      .mockResolvedValueOnce([{ id: 1, projectId: 7, workspaceId: 1, reason: 'expired', remindersSent: 1, createdAt: created, purgeAfter: new Date(NOW.getTime() + 13 * DAY) }])
      .mockResolvedValueOnce([])
    await svc.runYouTubeRetention()
    expect(prisma.youTubeDataPurge.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { remindersSent: 2 } })

    jest.clearAllMocks()
    emptyCron()
    prisma.project.findUnique.mockResolvedValue({ name: 'Acme', workspace: { name: 'Bliss', slug: 'bliss' } })
    prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 3, user: { email: 'admin@x.com' } }])
    prisma.youTubeDataPurge.findMany
      .mockResolvedValueOnce([{ id: 1, projectId: 7, workspaceId: 1, reason: 'expired', remindersSent: 2, createdAt: created, purgeAfter: new Date(NOW.getTime() + 4 * DAY) }])
      .mockResolvedValueOnce([])
    await svc.runYouTubeRetention()
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toMatch(/^Quedan 4 días/)
    expect(prisma.youTubeDataPurge.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { remindersSent: 3 } })
  })

  it('vencido pero la autorización volvió (p. ej. por propagación del token): cancela, no borra', async () => {
    emptyCron()
    prisma.youTubeDataPurge.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, projectId: 7, workspaceId: 1, reason: 'expired', accountId: 'sub-A', purgeAfter: NOW }])
    prisma.projectIntegration.findUnique.mockResolvedValue({ id: 9, status: 'expired', accountId: 'sub-A' })
    verifyAuthorization.mockResolvedValue('ok')
    const r = await svc.runYouTubeRetention()
    expect(r).toEqual(expect.objectContaining({ cancelled: 1, purged: 0 }))
    expect(prisma.youTubeSnapshot.deleteMany).not.toHaveBeenCalled()
  })

  it('a los 28 días de la caída, si sigue revocada: borra todo y suelta la integración', async () => {
    emptyCron()
    prisma.youTubeDataPurge.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, projectId: 7, workspaceId: 1, reason: 'expired', accountId: 'sub-A', purgeAfter: new Date(NOW.getTime() - 1000) }])
    prisma.projectIntegration.findUnique.mockResolvedValue({ id: 9, status: 'expired', accountId: 'sub-A' })
    verifyAuthorization.mockResolvedValue('revoked')
    prisma.monthlyReport.findMany.mockResolvedValue([])
    prisma.youTubeSnapshot.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ topVideos: JSON.stringify([{ id: 'v', coverUrl: img }]) }])

    const r = await svc.runYouTubeRetention()

    expect(r.purged).toBe(1)
    expect(prisma.youTubeSnapshot.deleteMany).toHaveBeenCalledWith({ where: { projectId: 7 } })
    expect(releaseGoogleConnections).toHaveBeenCalledWith({ integrationIds: [9] })
    expect(deleteImagesIfUnreferenced).toHaveBeenCalledWith(['11111111-1111-4111-8111-111111111111'])
  })

  it('desconectado a mano y no reconectado: al vencer borra (sin integración que probar)', async () => {
    emptyCron()
    prisma.youTubeDataPurge.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, projectId: 7, workspaceId: 1, reason: 'disconnected', purgeAfter: NOW }])
    prisma.projectIntegration.findUnique.mockResolvedValue(null)
    prisma.monthlyReport.findMany.mockResolvedValue([])
    const r = await svc.runYouTubeRetention()
    expect(r.purged).toBe(1)
    expect(verifyAuthorization).not.toHaveBeenCalled()
  })
})

describe('refreshYouTubeData (días 1 y 15)', () => {
  it('actualiza título/miniatura en snapshots e informes, quita los videos borrados y libera las miniaturas copiadas', async () => {
    prisma.projectIntegration.findMany.mockResolvedValue([{ id: 9, projectId: 7, workspaceId: 1, status: 'active' }])
    prisma.projectIntegration.findUnique.mockResolvedValue({ accessToken: 'x', expiresAt: null })
    verifyAuthorization.mockResolvedValue('ok')
    getValidAccessToken.mockResolvedValue('tok')
    prisma.youTubeSnapshot.findMany.mockResolvedValue([{ id: 1, topVideos: JSON.stringify([
      { id: 'v1', title: 'Viejo', coverUrl: img, viewCount: 1 },
      { id: 'gone', title: 'Borrado', coverUrl: 'https://i.ytimg.com/vi/gone/hq.jpg' },
    ]) }])
    prisma.monthlyReport.findMany.mockResolvedValue([{ id: 50, dataCache: JSON.stringify({ sections: { youtube: {
      topVideos: [{ id: 'gone', title: 'Borrado' }, { id: 'v1', title: 'Viejo' }], bestVideo: { id: 'gone', title: 'Borrado' },
    } } }) }])
    fetchVideosByIds.mockResolvedValue({ found: new Map([['v1', { title: 'Nuevo', coverUrl: 'https://i.ytimg.com/vi/v1/hq.jpg', viewCount: 99 }]]), calls: 1 })

    const r = await svc.refreshYouTubeData()

    expect(r).toEqual(expect.objectContaining({ projects: 1, videosRemoved: 2, calls: 1 }))
    expect(fetchVideosByIds).toHaveBeenCalledWith('tok', expect.arrayContaining(['v1', 'gone']))
    const snap = JSON.parse(prisma.youTubeSnapshot.update.mock.calls[0][0].data.topVideos)
    expect(snap).toEqual([expect.objectContaining({ id: 'v1', title: 'Nuevo', coverUrl: 'https://i.ytimg.com/vi/v1/hq.jpg', viewCount: 99 })])
    const report = JSON.parse(prisma.monthlyReport.update.mock.calls[0][0].data.dataCache)
    expect(report.sections.youtube.topVideos.map(v => v.id)).toEqual(['v1'])
    expect(report.sections.youtube.bestVideo).toEqual(expect.objectContaining({ id: 'v1', title: 'Nuevo' }))
    expect(deleteImagesIfUnreferenced).toHaveBeenCalledWith(['11111111-1111-4111-8111-111111111111'])
  })

  it('autorización revocada: no refresca (el cron diario programa el borrado)', async () => {
    prisma.projectIntegration.findMany.mockResolvedValue([{ id: 9, projectId: 7, workspaceId: 1, status: 'active' }])
    verifyAuthorization.mockResolvedValue('revoked')
    const r = await svc.refreshYouTubeData()
    expect(r.revoked).toBe(1)
    expect(fetchVideosByIds).not.toHaveBeenCalled()
  })
})
