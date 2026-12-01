// Qué proyectos entran al aviso mensual de SEO. Un proyecto dado de baja (aunque
// haya sido durante el mes que se revisa) no tiene que aparecer en el mail.
jest.mock('../../src/lib/prisma', () => ({
  project:               { findMany: jest.fn() },
  workspaceMember:       { findMany: jest.fn() },
  searchConsoleSnapshot: { findUnique: jest.fn() },
  keywordRanking:        { findMany: jest.fn() },
  backlinkSnapshot:      { findUnique: jest.fn() },
  backlinkCheck:         { findMany: jest.fn() },
  backlink:              { count: jest.fn() },
}))
jest.mock('../../src/services/email.service', () => ({ sendSeoAlertEmail: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { sendWorkspaceSeoAlerts } = require('../../src/services/seoAlerts.service')

beforeEach(() => {
  Object.values(prisma).forEach(m => Object.values(m).forEach(fn => fn.mockReset()))
  prisma.project.findMany.mockResolvedValue([])
})

it('solo revisa proyectos activos y con Marketing prendido', async () => {
  const r = await sendWorkspaceSeoAlerts({ id: 7, name: 'WS', slug: 'ws' }, '2026-11', '2026-10')
  expect(r).toEqual({ sent: false, reason: 'sin alertas' })
  expect(prisma.project.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ workspaceId: 7, active: true, marketingEnabled: true }),
  }))
})
