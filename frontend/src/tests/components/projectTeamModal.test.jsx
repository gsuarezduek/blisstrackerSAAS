import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { TeamModal } from '../../pages/project-detail/info'

// El equipo de un proyecto lo edita un admin o cualquiera que ya sea del equipo
// (PUT /api/projects/:id/team). Alguien del equipo suma gente y agentes, saca agentes y
// puede salir él, pero no sacar a otra persona: esa X no se le muestra.
vi.mock('../../hooks/useMembers', () => ({ default: () => ({ members: [], byId: new Map() }) }))
vi.mock('../../hooks/useRoles', () => ({ default: () => ({ labelFor: r => r, roles: [] }) }))

const ME = 1
const project = {
  id: 10, name: 'Cliente X', isPrivate: false,
  members: [{ user: { id: ME, name: 'Yo' } }, { user: { id: 2, name: 'Ana' } }],
  agents: [{ agent: { id: 5, label: 'SEO bot', color: 'violet' } }],
}

function renderModal({ isAdmin = false, teamError = '', syncTeam = vi.fn(), syncAgents = vi.fn() } = {}) {
  render(
    <MemoryRouter>
      <TeamModal
        data={{ project }}
        allUsers={[]}
        allAgents={[]}
        teamQuery=""
        setTeamQuery={() => {}}
        syncTeam={syncTeam}
        syncAgents={syncAgents}
        teamSaving={false}
        teamError={teamError}
        authUser={{ id: ME, isAdmin }}
        onClose={() => {}}
      />
    </MemoryRouter>,
  )
  return { syncTeam, syncAgents }
}

describe('TeamModal — quién puede sacar a quién', () => {
  it('alguien del equipo (no admin) puede salir él, pero no ve la X de otra persona', () => {
    const { syncTeam } = renderModal()
    const anaRow = screen.getByText('Ana').closest('div.flex.items-center.justify-between')
    expect(anaRow.querySelector('button')).toBeNull()
    fireEvent.click(screen.getByTitle('Salir del proyecto'))
    expect(syncTeam).toHaveBeenCalledWith([{ id: 2, name: 'Ana' }])
  })

  it('alguien del equipo (no admin) puede sacar un agente', () => {
    const { syncAgents } = renderModal()
    const agentRow = screen.getByText('SEO bot').closest('div.flex.items-center.justify-between')
    fireEvent.click(agentRow.querySelector('button'))
    expect(syncAgents).toHaveBeenCalledWith([])
  })

  it('un admin ve la X de todas las personas', () => {
    const { syncTeam } = renderModal({ isAdmin: true })
    fireEvent.click(screen.getAllByTitle('Quitar del proyecto')[0])
    expect(syncTeam).toHaveBeenCalledWith([{ id: ME, name: 'Yo' }])
  })

  it('muestra el error que devolvió el backend', () => {
    renderModal({ teamError: 'Solo un admin puede sacar a otra persona del equipo.' })
    expect(screen.getByRole('alert')).toHaveTextContent('Solo un admin puede sacar')
  })
})
