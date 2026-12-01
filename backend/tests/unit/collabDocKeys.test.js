// Los documentos colaborativos de EOS (notas de la L10 y nota mensual del
// Scorecard) se identifican por semana/mes, que se repiten entre workspaces, y
// Hocuspocus guarda los documentos en memoria por nombre. Sin el workspace en el
// docKey, dos workspaces con la misma semana abierta compartían el mismo Y.Doc.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
}))
jest.mock('../../src/lib/jwt', () => ({ verifyToken: jest.fn() }))
jest.mock('../../src/lib/sessionFreshness', () => ({ sessionRevoked: jest.fn(() => Promise.resolve(false)) }))

const prisma = require('../../src/lib/prisma')
const { verifyToken } = require('../../src/lib/jwt')
const { parseDocKey, scopedKey, eosMeetingDocKey, scorecardNoteDocKey } = require('../../src/lib/collab/docKeys')
const { resolveDocAccess } = require('../../src/lib/collab/docAccess')

describe('docKeys', () => {
  it('parseDocKey separa en el primer ":" (el resto queda en rawId)', () => {
    expect(parseDocKey('eosMeeting:7:2026-W49')).toEqual({ kind: 'eosMeeting', rawId: '7:2026-W49' })
    expect(parseDocKey('lead:12')).toEqual({ kind: 'lead', rawId: '12' })
    expect(parseDocKey('sinid:')).toBeNull()
    expect(parseDocKey(null)).toBeNull()
  })

  it('scopedKey devuelve la clave solo si el workspace coincide', () => {
    expect(scopedKey('7:2026-W49', 7)).toBe('2026-W49')
    expect(scopedKey('7:2026-11', '7')).toBe('2026-11')
    expect(scopedKey('8:2026-W49', 7)).toBeNull()
    // Formato viejo, sin workspace: no se acepta.
    expect(scopedKey('2026-W49', 7)).toBeNull()
  })

  it('los builders arman el mismo formato que el frontend', () => {
    expect(eosMeetingDocKey(7, '2026-W49')).toBe('eosMeeting:7:2026-W49')
    expect(scorecardNoteDocKey(7, '2026-11')).toBe('scorecardNote:7:2026-11')
  })
})

describe('resolveDocAccess — docs de EOS', () => {
  beforeEach(() => {
    verifyToken.mockReturnValue({ userId: 1, workspaceId: 7, isSuperAdmin: false, name: 'Ana' })
    prisma.workspace.findUnique.mockResolvedValue({ id: 7, disabledFeatureKeys: '[]' })
    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, role: 'admin', active: true })
    prisma.featureFlag.findUnique.mockResolvedValue({ key: 'eos', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  })

  it('deja entrar a las notas de la L10 y del mes del propio workspace', async () => {
    await expect(resolveDocAccess('eosMeeting:7:2026-W49', 't')).resolves.toMatchObject({ workspaceId: 7 })
    await expect(resolveDocAccess('scorecardNote:7:2026-11', 't')).resolves.toMatchObject({ workspaceId: 7 })
  })

  it('rechaza el doc de otro workspace con la misma semana', async () => {
    await expect(resolveDocAccess('eosMeeting:8:2026-W49', 't')).rejects.toThrow('otro workspace')
    await expect(resolveDocAccess('scorecardNote:8:2026-11', 't')).rejects.toThrow('otro workspace')
  })

  it('rechaza el formato viejo sin workspace', async () => {
    await expect(resolveDocAccess('eosMeeting:2026-W49', 't')).rejects.toThrow('otro workspace')
  })

  it('un período mal formado sigue siendo inválido', async () => {
    await expect(resolveDocAccess('scorecardNote:7:2026-W49', 't')).rejects.toThrow('Período inválido')
  })

  it('un member no entra aunque el doc sea de su workspace', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, role: 'member', active: true })
    await expect(resolveDocAccess('eosMeeting:7:2026-W49', 't')).rejects.toThrow('administrador')
  })
})
