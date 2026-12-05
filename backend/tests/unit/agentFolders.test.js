/**
 * Carpetas de agentes: reglas de sincronización con el equipo de los proyectos
 * (services/agentFolders.service.js). Lo que más importa fijar: salir de una carpeta
 * borra SOLO las filas `viaFolder`, nunca una asociación cargada a mano desde el
 * proyecto, y entrar nunca degrada una fila manual a `viaFolder`.
 */
jest.mock('../../src/lib/prisma', () => {
  const p = {
    agentFolder:   { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), delete: jest.fn() },
    mcpToken:      { findMany: jest.fn(), updateMany: jest.fn() },
    projectAgent:  { createMany: jest.fn(), deleteMany: jest.fn() },
    project:       { findFirst: jest.fn() },
    projectMember: { findUnique: jest.fn() },
  }
  p.$transaction = jest.fn(fn => fn(p))
  return p
})

const prisma = require('../../src/lib/prisma')
const svc = require('../../src/services/agentFolders.service')

const WS = 1
const ME = 7

// mcpToken.findMany se usa con tres formas: los agentes a mover (select con folder),
// los vivos de una lista (where.id + revokedAt) y los vivos de una carpeta (where.folderId).
function mockTokens({ owned = [], live = null, inFolder = {} } = {}) {
  prisma.mcpToken.findMany.mockImplementation(({ where }) => {
    if (where.userId !== undefined) return Promise.resolve(owned.filter(a => where.id.in.includes(a.id)))
    if (where.folderId !== undefined) return Promise.resolve((inFolder[where.folderId] ?? []).map(id => ({ id })))
    const ids = where.id.in
    return Promise.resolve((live ?? ids).filter(id => ids.includes(id)).map(id => ({ id })))
  })
}

const folder = (over = {}) => ({ id: 50, workspaceId: WS, userId: ME, name: 'SEO', projectId: null, archivedAt: null, ...over })

beforeEach(() => {
  jest.clearAllMocks()
  prisma.projectAgent.deleteMany.mockResolvedValue({ count: 0 })
})

describe('moveAgents', () => {
  it('entrar a una carpeta vinculada suma al equipo con viaFolder, sin pisar una fila manual', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folder({ projectId: 3 }))
    mockTokens({ owned: [{ id: 2, folderId: null, folder: null }] })

    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: 50 })

    // skipDuplicates: si ya había una fila cargada a mano, queda como estaba (viaFolder false).
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 3, agentId: 2, viaFolder: true }], skipDuplicates: true,
    })
    expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [2] } }, data: { folderId: 50 } })
  })

  it('salir de una carpeta vinculada borra solo la fila que puso la carpeta', async () => {
    mockTokens({ owned: [{ id: 2, folderId: 50, folder: { projectId: 3, archivedAt: null } }] })

    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: null })

    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({
      where: { projectId: 3, agentId: { in: [2] }, viaFolder: true },
    })
    expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [2] } }, data: { folderId: null } })
  })

  it('pasar de una carpeta de P a otra de Q: sale de P y entra a Q', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folder({ id: 60, projectId: 4 }))
    mockTokens({ owned: [{ id: 2, folderId: 50, folder: { projectId: 3, archivedAt: null } }] })

    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: 60 })

    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] }, viaFolder: true } })
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({ data: [{ projectId: 4, agentId: 2, viaFolder: true }], skipDuplicates: true })
  })

  it('entre dos carpetas del mismo proyecto no toca el equipo', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folder({ id: 60, projectId: 3 }))
    mockTokens({ owned: [{ id: 2, folderId: 50, folder: { projectId: 3, archivedAt: null } }] })

    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: 60 })

    expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
    expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
  })

  it('un agente revocado se mueve de carpeta pero no entra al equipo', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folder({ projectId: 3 }))
    mockTokens({
      owned: [{ id: 2, folderId: null, folder: null }, { id: 9, folderId: null, folder: null }],
      live: [2],
    })

    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2, 9], folderId: 50 })

    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 3, agentId: 2, viaFolder: true }], skipDuplicates: true,
    })
  })

  it('salir de una carpeta archivada no toca el equipo (ya había salido al archivarla)', async () => {
    mockTokens({ owned: [{ id: 2, folderId: 50, folder: { projectId: 3, archivedAt: new Date() } }] })
    await svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: null })
    expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
  })

  it('un agente ajeno o de otro workspace → 404 y no se escribe nada', async () => {
    mockTokens({ owned: [] }) // el where con userId + workspaceId no lo devuelve
    await expect(svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: null }))
      .rejects.toMatchObject({ status: 404 })
    expect(prisma.mcpToken.updateMany).not.toHaveBeenCalled()
    expect(prisma.mcpToken.findMany.mock.calls[0][0].where).toMatchObject({ userId: ME, workspaceId: WS })
  })

  it('una carpeta ajena → 404; una archivada → 400', async () => {
    prisma.agentFolder.findFirst.mockResolvedValueOnce(null)
    await expect(svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: 99 }))
      .rejects.toMatchObject({ status: 404 })
    expect(prisma.agentFolder.findFirst.mock.calls[0][0].where).toEqual({ id: 99, workspaceId: WS, userId: ME })

    prisma.agentFolder.findFirst.mockResolvedValueOnce(folder({ archivedAt: new Date() }))
    await expect(svc.moveAgents({ workspaceId: WS, userId: ME, agentIds: [2], folderId: 50 }))
      .rejects.toMatchObject({ status: 400 })
  })
})

describe('updateFolder', () => {
  it('vincular una carpeta libre suma a todos sus agentes vivos', async () => {
    mockTokens({ inFolder: { 50: [2, 5] } })
    await svc.updateFolder(folder(), { projectId: 3 })
    expect(prisma.mcpToken.findMany.mock.calls[0][0].where).toEqual({ folderId: 50, revokedAt: null })
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 3, agentId: 2, viaFolder: true }, { projectId: 3, agentId: 5, viaFolder: true }],
      skipDuplicates: true,
    })
    expect(prisma.agentFolder.update).toHaveBeenCalledWith({ where: { id: 50 }, data: { projectId: 3 } })
  })

  it('desvincular saca solo lo que puso la carpeta', async () => {
    mockTokens({ inFolder: { 50: [2] } })
    await svc.updateFolder(folder({ projectId: 3 }), { projectId: null })
    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] }, viaFolder: true } })
    expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
  })

  it('cambiar de proyecto: sale del viejo y entra al nuevo', async () => {
    mockTokens({ inFolder: { 50: [2] } })
    await svc.updateFolder(folder({ projectId: 3 }), { projectId: 4 })
    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] }, viaFolder: true } })
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({ data: [{ projectId: 4, agentId: 2, viaFolder: true }], skipDuplicates: true })
  })

  it('archivar es salir y desarchivar es entrar', async () => {
    mockTokens({ inFolder: { 50: [2] } })
    const archivedAt = new Date()
    await svc.updateFolder(folder({ projectId: 3 }), { archivedAt })
    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] }, viaFolder: true } })

    jest.clearAllMocks()
    mockTokens({ inFolder: { 50: [2] } })
    await svc.updateFolder(folder({ projectId: 3, archivedAt }), { archivedAt: null })
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({ data: [{ projectId: 3, agentId: 2, viaFolder: true }], skipDuplicates: true })
  })

  it('renombrar o reordenar no toca el equipo', async () => {
    await svc.updateFolder(folder({ projectId: 3 }), { name: 'Otro', sortOrder: 2 })
    expect(prisma.mcpToken.findMany).not.toHaveBeenCalled()
    expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
    expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
    expect(prisma.agentFolder.update).toHaveBeenCalledWith({ where: { id: 50 }, data: { name: 'Otro', sortOrder: 2 } })
  })
})

describe('deleteFolder', () => {
  it('saca del equipo lo que puso la carpeta, deja a los agentes sin carpeta y la borra', async () => {
    mockTokens({ inFolder: { 50: [2, 5] } })
    prisma.projectAgent.deleteMany.mockResolvedValue({ count: 1 }) // el 5 estaba cargado a mano

    const result = await svc.deleteFolder(folder({ projectId: 3 }))

    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2, 5] }, viaFolder: true } })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { folderId: 50 }, data: { folderId: null } })
    expect(prisma.agentFolder.delete).toHaveBeenCalledWith({ where: { id: 50 } })
    expect(result).toEqual({ removedFromTeam: 1 })
  })

  it('una carpeta libre no toca ningún equipo', async () => {
    const result = await svc.deleteFolder(folder())
    expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
    expect(result).toEqual({ removedFromTeam: 0 })
  })
})

describe('vincular a un proyecto (regla de la Fase 1)', () => {
  it('quien no es del equipo ni admin → 403', async () => {
    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente', active: true })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    await expect(svc.assertCanLinkProject({ workspaceId: WS, actor: { userId: ME, isAdmin: false }, projectId: 3 }))
      .rejects.toMatchObject({ status: 403, code: 'FOLDER_LINK_FORBIDDEN' })
  })

  it('un miembro del equipo o un admin pueden; un proyecto inactivo o de otro workspace no', async () => {
    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente', active: true })
    prisma.projectMember.findUnique.mockResolvedValue({ projectId: 3, userId: ME })
    await expect(svc.assertCanLinkProject({ workspaceId: WS, actor: { userId: ME, isAdmin: false }, projectId: 3 }))
      .resolves.toMatchObject({ id: 3 })

    prisma.projectMember.findUnique.mockResolvedValue(null)
    await expect(svc.assertCanLinkProject({ workspaceId: WS, actor: { userId: ME, isAdmin: true }, projectId: 3 }))
      .resolves.toMatchObject({ id: 3 })

    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente', active: false })
    await expect(svc.assertCanLinkProject({ workspaceId: WS, actor: { userId: ME, isAdmin: true }, projectId: 3 }))
      .rejects.toMatchObject({ status: 400 })

    prisma.project.findFirst.mockResolvedValue(null)
    await expect(svc.assertCanLinkProject({ workspaceId: WS, actor: { userId: ME, isAdmin: true }, projectId: 3 }))
      .rejects.toMatchObject({ status: 404 })
    expect(prisma.project.findFirst.mock.calls.at(-1)[0].where).toEqual({ id: 3, workspaceId: WS })
  })
})

describe('unicidad entre mis carpetas activas', () => {
  it('nombre repetido sin distinguir mayúsculas → 409', async () => {
    prisma.agentFolder.findMany.mockResolvedValue([{ id: 1, name: 'Clientes SEO', projectId: null }])
    await expect(svc.assertUniqueFolder({ workspaceId: WS, userId: ME, name: 'clientes seo', projectId: null }))
      .rejects.toMatchObject({ status: 409, code: 'FOLDER_NAME_TAKEN' })
    expect(prisma.agentFolder.findMany.mock.calls[0][0].where).toEqual({ workspaceId: WS, userId: ME, archivedAt: null })
  })

  it('dos carpetas mías vinculadas al mismo proyecto → 409', async () => {
    prisma.agentFolder.findMany.mockResolvedValue([{ id: 1, name: 'A', projectId: 3 }])
    await expect(svc.assertUniqueFolder({ workspaceId: WS, userId: ME, name: 'B', projectId: 3 }))
      .rejects.toMatchObject({ status: 409, code: 'FOLDER_PROJECT_TAKEN' })
  })
})
