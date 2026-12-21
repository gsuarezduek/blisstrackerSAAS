// Situación de la cuenta colaborativa: quién puede abrir el documento de una hoja
// (docKey "situation:<id>"). Mismo criterio que los endpoints HTTP: cualquier
// miembro del workspace, salvo proyecto privado (equipo o admin), con la sección
// prendida, y solo la hoja actual.
jest.mock('../../src/lib/prisma', () => ({
  workspace:             { findUnique: jest.fn() },
  workspaceMember:       { findUnique: jest.fn() },
  projectMember:         { findUnique: jest.fn() },
  projectSituationEntry: { findFirst: jest.fn() },
}))
jest.mock('../../src/lib/jwt', () => ({ verifyToken: jest.fn() }))
jest.mock('../../src/lib/sessionFreshness', () => ({ sessionRevoked: jest.fn(() => Promise.resolve(false)) }))

const prisma = require('../../src/lib/prisma')
const { verifyToken } = require('../../src/lib/jwt')
const { resolveDocAccess } = require('../../src/lib/collab/docAccess')

function setup({ role = 'member', isPrivate = false, situationEnabled = true, latestId = 3, teamMember = false } = {}) {
  verifyToken.mockReturnValue({ userId: 1, workspaceId: 7, isSuperAdmin: false, name: 'Ana' })
  prisma.workspace.findUnique.mockResolvedValue({ id: 7 })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, role, active: true })
  prisma.projectMember.findUnique.mockResolvedValue(teamMember ? { projectId: 20, userId: 1 } : null)
  prisma.projectSituationEntry.findFirst
    .mockResolvedValueOnce({ projectId: 20, project: { isPrivate, situationEnabled } }) // la hoja pedida
    .mockResolvedValueOnce({ id: latestId, content: '<p>x</p>' })                       // la más nueva
}

beforeEach(() => jest.resetAllMocks())

describe('resolveDocAccess — situation:<id>', () => {
  it('cualquier miembro del workspace edita la hoja actual', async () => {
    setup()
    await expect(resolveDocAccess('situation:3', 'tok')).resolves.toEqual({ userId: 1, workspaceId: 7, name: 'Ana' })
    // La hoja se busca dentro del workspace del token.
    expect(prisma.projectSituationEntry.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { id: 3, project: { workspaceId: 7 } },
    }))
  })

  it('rechaza una hoja anterior (solo lectura)', async () => {
    setup({ latestId: 4 })
    await expect(resolveDocAccess('situation:3', 'tok')).rejects.toThrow(/ya no es la actual/)
  })

  it('rechaza una hoja de otro workspace (o que no existe)', async () => {
    verifyToken.mockReturnValue({ userId: 1, workspaceId: 7, isSuperAdmin: false })
    prisma.workspace.findUnique.mockResolvedValue({ id: 7 })
    prisma.workspaceMember.findUnique.mockResolvedValue({ role: 'member', active: true })
    prisma.projectSituationEntry.findFirst.mockResolvedValue(null)
    await expect(resolveDocAccess('situation:3', 'tok')).rejects.toThrow('Hoja no encontrada')
  })

  it('con la sección apagada no se conecta nadie', async () => {
    setup({ role: 'admin', situationEnabled: false })
    await expect(resolveDocAccess('situation:3', 'tok')).rejects.toThrow(/deshabilitada/)
  })

  it('proyecto privado: alguien de afuera del equipo no entra', async () => {
    setup({ isPrivate: true })
    await expect(resolveDocAccess('situation:3', 'tok')).rejects.toThrow(/privado/)
  })

  it('proyecto privado: el equipo y los admins sí', async () => {
    setup({ isPrivate: true, teamMember: true })
    await expect(resolveDocAccess('situation:3', 'tok')).resolves.toMatchObject({ userId: 1 })
    setup({ isPrivate: true, role: 'admin' })
    await expect(resolveDocAccess('situation:3', 'tok')).resolves.toMatchObject({ userId: 1 })
  })
})
