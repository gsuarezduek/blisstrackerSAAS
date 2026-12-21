// Leer EOS por MCP (notas de la L10, reuniones trimestrales/anuales, notas del
// Scorecard) exige que la PERSONA dueña del token pueda verlo en la app: admin u
// owner del workspace, con el módulo habilitado.
//
// El agente nunca tiene un JWT de sesión: `apiBridge.callApi` firma uno de 2 minutos
// con `mintInternalToken`, que lleva solo `userId` (sin `role`) e `isSuperAdmin:
// false`. Por eso el permiso sale de la membresía en la DB (`resolveWorkspace` +
// `workspaceAdminOnly`) y no puede subir por encima del rol real. Acá se usa ESA
// misma función para firmar, así el test se rompe si el puente cambia la forma del
// token.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
}))
// Los controllers se reemplazan por un "llegó": lo que se prueba es la barrera de
// permisos de la ruta, no la lectura (que tiene sus propios tests).
jest.mock('../../src/controllers/eosTraction.controller', () => {
  const actual = jest.requireActual('../../src/controllers/eosTraction.controller')
  const reached = (req, res) => res.json({ reached: true })
  return { ...actual, getWeek: jest.fn(reached), listSpecialMeetings: jest.fn(reached) }
})
jest.mock('../../src/controllers/eosScorecard.controller', () => {
  const actual = jest.requireActual('../../src/controllers/eosScorecard.controller')
  const reached = (req, res) => res.json({ reached: true })
  return { ...actual, getScorecardNotesIndex: jest.fn(reached), getScorecardNote: jest.fn(reached) }
})

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const { mintInternalToken } = require('../../src/mcp/apiBridge')
const traction = require('../../src/controllers/eosTraction.controller')
const scorecard = require('../../src/controllers/eosScorecard.controller')
const app = require('../../src/app')

// Lo que llaman eos_week_get, eos_meetings_special_list y eos_scorecard_note_get.
const READS = [
  '/api/eos/traction/week?week=2026-W49',
  '/api/eos/traction/meetings/special',
  '/api/eos/scorecard/notes',
  '/api/eos/scorecard/notes/2026-11',
]

const WORKSPACE = { id: 7, slug: 'bliss', status: 'active', name: 'B', timezone: 'America/Argentina/Buenos_Aires', disabledFeatureKeys: '[]' }

function asAgent(url, token = mintInternalToken(1, 55, 'Grok')) {
  return request(app).get(url).set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
}

function memberIs(fields) {
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, active: true, ...fields })
}

function noControllerReached() {
  expect(traction.getWeek).not.toHaveBeenCalled()
  expect(traction.listSpecialMeetings).not.toHaveBeenCalled()
  expect(scorecard.getScorecardNotesIndex).not.toHaveBeenCalled()
  expect(scorecard.getScorecardNote).not.toHaveBeenCalled()
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue(WORKSPACE)
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({ key: where.key, enabledGlobally: true, enabledWorkspaceIds: '[]' }))
  memberIs({ role: 'admin' })
})

describe('leer EOS por MCP', () => {
  it('el token interno no trae rol: el permiso no puede salir del token', () => {
    const claims = jwt.decode(mintInternalToken(1, 55, 'Grok'))
    expect(claims.role).toBeUndefined()
    expect(claims.isSuperAdmin).toBe(false)
  })

  it.each(['admin', 'owner'])('con un token de un %s, lee', async role => {
    memberIs({ role })
    for (const url of READS) {
      const res = await asAgent(url)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ reached: true })
    }
  })

  it('con un token de un member, 403 en todas las lecturas', async () => {
    memberIs({ role: 'member' })
    for (const url of READS) {
      const res = await asAgent(url)
      expect(res.status).toBe(403)
    }
    noControllerReached()
  })

  it('una persona que bajó de admin a member pierde el acceso en el acto, sin regenerar el token', async () => {
    const token = mintInternalToken(1, 55, 'Grok')
    expect((await asAgent(READS[0], token)).status).toBe(200)
    memberIs({ role: 'member' })
    expect((await asAgent(READS[0], token)).status).toBe(403)
  })

  it('un miembro desactivado no lee nada', async () => {
    memberIs({ role: 'admin', active: false })
    for (const url of READS) expect((await asAgent(url)).status).toBe(403)
    noControllerReached()
  })

  it('quien no es miembro del workspace no lee nada', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue(null)
    for (const url of READS) expect((await asAgent(url)).status).toBe(403)
    noControllerReached()
  })

  it('con EOS apagado en el workspace, ni un admin lee (el agente no hereda el bypass de super admin)', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ ...WORKSPACE, disabledFeatureKeys: '["eos"]' })
    for (const url of READS) {
      const res = await asAgent(url)
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('FEATURE_NOT_ENABLED')
    }
    noControllerReached()
  })
})
