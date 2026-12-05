import { describe, it, expect } from 'vitest'
import { groupAgents, linkableProjects, teamExitWarning, folderDisplayName } from '../../lib/agentFolders'

const folders = [
  { id: 1, name: 'SEO', projectId: null, project: null, archivedAt: null },
  { id: 2, name: 'viejo', projectId: 3, project: { id: 3, name: 'Cliente X', active: true }, archivedAt: null, viaFolderCount: 2 },
  { id: 9, name: 'Archivada', projectId: null, project: null, archivedAt: '2026-11-01' },
]
const tokens = [
  { id: 10, label: 'Redactor', description: 'Escribe notas', folderId: 1 },
  { id: 11, label: 'Reportes', folderId: 2 },
  { id: 12, label: 'Suelto', folderId: null },
  { id: 13, label: 'Perdido', folderId: 777 }, // carpeta que ya no está
  { id: 14, label: 'Guardado', folderId: 9 },
  { id: 15, label: 'Baja', folderId: 1, revokedAt: '2026-10-01' },
]

describe('groupAgents', () => {
  it('carpetas activas en orden, "Sin carpeta" al final, archivadas y revocados aparte', () => {
    const { sections, archived, revoked } = groupAgents({ tokens, folders })
    expect(sections.map(s => s.key)).toEqual(['f1', 'f2', 'none'])
    expect(sections[0].agents.map(t => t.id)).toEqual([10]) // el revocado no está en la carpeta
    // Una carpeta que no vino en la lista no hace desaparecer al agente.
    expect(sections[2].agents.map(t => t.id)).toEqual([12, 13])
    expect(archived.map(s => s.key)).toEqual(['f9'])
    expect(archived[0].agents.map(t => t.id)).toEqual([14])
    expect(revoked.map(t => t.id)).toEqual([15])
  })

  it('con búsqueda deja solo las secciones con coincidencias, y busca también en la descripción (sin tildes)', () => {
    const { sections, archived } = groupAgents({ tokens, folders, query: 'escribé' })
    expect(sections.map(s => s.key)).toEqual(['f1'])
    expect(archived).toEqual([])
  })

  it('sin búsqueda muestra también las carpetas vacías', () => {
    const { sections } = groupAgents({ tokens: [], folders })
    expect(sections.map(s => s.key)).toEqual(['f1', 'f2', 'none'])
  })
})

describe('linkableProjects', () => {
  const projects = [
    { id: 3, name: 'Cliente X', active: true, members: [{ user: { id: 7 } }] },
    { id: 4, name: 'Cliente Y', active: true, members: [{ user: { id: 7 } }] },
    { id: 5, name: 'Ajeno', active: true, members: [{ user: { id: 8 } }] },
    { id: 6, name: 'Privado', active: true, locked: true, members: [] },
    { id: 7, name: 'Inactivo', active: false, members: [{ user: { id: 7 } }] },
  ]

  it('solo activos, visibles, donde estoy en el equipo y sin otra carpeta mía vinculada', () => {
    expect(linkableProjects({ projects, folders, userId: 7, isAdmin: false }).map(p => p.id)).toEqual([4])
  })

  it('un admin ve todos los visibles; al re-vincular la misma carpeta, su proyecto vuelve a estar', () => {
    expect(linkableProjects({ projects, folders, userId: 7, isAdmin: true }).map(p => p.id)).toEqual([4, 5])
    expect(linkableProjects({ projects, folders, userId: 7, isAdmin: false, excludeFolderId: 2 }).map(p => p.id)).toEqual([3, 4])
  })

  it('filtra por nombre', () => {
    expect(linkableProjects({ projects, folders, userId: 7, isAdmin: true, query: 'aje' }).map(p => p.id)).toEqual([5])
  })
})

describe('textos', () => {
  it('nombre visible: el del proyecto si está vinculada', () => {
    expect(folderDisplayName(folders[1])).toBe('Cliente X')
    expect(folderDisplayName(folders[0])).toBe('SEO')
  })

  it('aviso de salida del equipo solo si la carpeta sumó a alguien', () => {
    expect(teamExitWarning(folders[1])).toBe('2 agentes dejan el equipo de «Cliente X» (los que sumó esta carpeta).')
    expect(teamExitWarning(folders[0])).toBe('')
    expect(teamExitWarning({ ...folders[1], viaFolderCount: 0 })).toBe('')
  })
})
