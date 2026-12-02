// Desconectar una integración (integrations.controller#disconnect):
//  - YouTube no borra sus datos en el momento: programa el borrado y devuelve la fecha;
//  - todo pasa por releaseGoogleConnections (revoca solo si es el último uso de la
//    cuenta) y la respuesta trae dónde sigue conectada;
//  - recuerda los IDs configurados para la próxima conexión;
//  - la vista previa del confirm (disconnect-preview) no toca nada.
jest.mock('../../src/lib/prisma', () => ({
  workspace:          { findUnique: jest.fn() },
  workspaceMember:    { findUnique: jest.fn() },
  featureFlag:        { findUnique: jest.fn() },
  project:            { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  projectMember:      { findUnique: jest.fn() },
  projectIntegration: { findUnique: jest.fn(), findFirst: jest.fn() },
}))
jest.mock('../../src/services/googleRevoke.service', () => ({
  ...jest.requireActual('../../src/services/googleRevoke.service'),
  releaseGoogleConnections: jest.fn(),
  previewRelease:           jest.fn(),
}))
jest.mock('../../src/services/youtubeRetention.service', () => ({
  ...jest.requireActual('../../src/services/youtubeRetention.service'),
  scheduleYouTubePurge: jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')
const { releaseGoogleConnections, previewRelease } = require('../../src/services/googleRevoke.service')
const { scheduleYouTubePurge } = require('../../src/services/youtubeRetention.service')

const SECRET = process.env.JWT_SECRET
const PROJECT_ID = 10
const auth = () => `Bearer ${jwt.sign({ userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'T', email: 't@t.com' }, SECRET)}`

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'bliss', status: 'active', name: 'Bliss', disabledFeatureKeys: '[]', moduleAccess: null })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'admin', active: true })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'marketing', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, integrationDefaults: null })
  releaseGoogleConnections.mockResolvedValue({ revoked: 0, kept: 1, unknownAccount: 0, stillConnectedIn: ['Google Analytics de Acme'] })
})

describe('DELETE /api/marketing/projects/:id/integrations/google_youtube', () => {
  it('programa el borrado de los datos (no borra ya) y suelta la conexión', async () => {
    const purgeAfter = new Date('2026-12-16T12:00:00Z')
    prisma.projectIntegration.findUnique.mockResolvedValue({ id: 33, type: 'google_youtube', propertyId: 'UC123', accountId: 'sub-A', accountEmail: 'a@x.com' })
    scheduleYouTubePurge.mockResolvedValue({ purgeAfter })

    const res = await request(app)
      .delete(`/api/marketing/projects/${PROJECT_ID}/integrations/google_youtube`)
      .set('Authorization', auth()).set('X-Workspace', 'bliss')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, revoked: false, stillConnectedIn: ['Google Analytics de Acme'], youtubePurgeAfter: purgeAfter.toISOString() })
    expect(scheduleYouTubePurge).toHaveBeenCalledWith({ projectId: PROJECT_ID, workspaceId: 1, reason: 'disconnected', accountId: 'sub-A', accountEmail: 'a@x.com' })
    expect(releaseGoogleConnections).toHaveBeenCalledWith({ integrationIds: [33], viewer: { workspaceId: 1, userId: 1 } })
    // El canal elegido se recuerda para la próxima conexión.
    expect(JSON.parse(prisma.project.update.mock.calls[0][0].data.integrationDefaults)).toEqual({ google_youtube: { propertyId: 'UC123' } })
  })
})

describe('DELETE otras integraciones', () => {
  it('GA4: suelta la conexión sin programar borrados de YouTube', async () => {
    prisma.projectIntegration.findUnique.mockResolvedValue({ id: 34, type: 'google_analytics', accountId: 'sub-A' })
    const res = await request(app)
      .delete(`/api/marketing/projects/${PROJECT_ID}/integrations/google_analytics`)
      .set('Authorization', auth()).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expect(res.body.youtubePurgeAfter).toBeNull()
    expect(scheduleYouTubePurge).not.toHaveBeenCalled()
    expect(releaseGoogleConnections).toHaveBeenCalledWith(expect.objectContaining({ integrationIds: [34] }))
  })

  it('404 si no existe', async () => {
    prisma.projectIntegration.findUnique.mockResolvedValue(null)
    const res = await request(app)
      .delete(`/api/marketing/projects/${PROJECT_ID}/integrations/google_ads`)
      .set('Authorization', auth()).set('X-Workspace', 'bliss')
    expect(res.status).toBe(404)
    expect(releaseGoogleConnections).not.toHaveBeenCalled()
  })
})

describe('GET .../integrations/:type/disconnect-preview', () => {
  it('YouTube: dónde sigue conectada + la fecha de borrado, sin tocar nada', async () => {
    prisma.projectIntegration.findFirst.mockResolvedValue({ id: 33 })
    previewRelease.mockResolvedValue({ stillConnectedIn: [], unknownAccount: false })
    const res = await request(app)
      .get(`/api/marketing/projects/${PROJECT_ID}/integrations/google_youtube/disconnect-preview`)
      .set('Authorization', auth()).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expect(res.body.stillConnectedIn).toEqual([])
    expect(new Date(res.body.youtubePurgeAfter).getTime()).toBeGreaterThan(Date.now() + 5 * 24 * 3600e3)
    expect(releaseGoogleConnections).not.toHaveBeenCalled()
  })

  it('una integración que no es de Google no consulta usos de Google', async () => {
    prisma.projectIntegration.findFirst.mockResolvedValue({ id: 40 })
    const res = await request(app)
      .get(`/api/marketing/projects/${PROJECT_ID}/integrations/instagram/disconnect-preview`)
      .set('Authorization', auth()).set('X-Workspace', 'bliss')
    expect(res.body).toEqual({ stillConnectedIn: [], unknownAccount: false, youtubePurgeAfter: null })
    expect(previewRelease).not.toHaveBeenCalled()
  })
})
