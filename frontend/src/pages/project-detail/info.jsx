import ProjectInfoTab from '../../components/ProjectInfoTab'
import ClientPortalConfig from '../../components/ClientPortalConfig'
import ProjectPrivacyToggle from '../../components/ProjectPrivacyToggle'
import ProjectModulesToggle from '../../components/ProjectModulesToggle'
import UserLink from '../../components/UserLink'
import { avatarUrl } from '../../utils/avatarUrl'
import RoleBadge from '../../components/RoleBadge'
import { matchesSearch } from '../../utils/textSearch'
import AgentAvatar from '../../components/ui/AgentAvatar'
import AgentLink from '../../components/AgentLink'
import AgentShareActions from '../../components/AgentShareActions'
import useAgentRoster from '../../hooks/useAgentRoster'

// Pestaña "Ajustes" — configuración del proyecto: servicios, equipo, portal del
// cliente y datos del proyecto (sitio web, redes). Links y accesos viven en su
// propia pestaña porque se usan a diario; esto se toca de vez en cuando.
export default function InfoTab({
  data, setData, authUser,
  editingServices, setEditingServices, servicesDraft, setServicesDraft, allServices, servicesSaving,
  onOpenServicesEdit, onSaveServices, onOpenTeamEdit,
}) {
  const canEditProject = authUser?.isAdmin || (data.project.members ?? []).some(pm => pm.user.id === authUser?.id)
  // Compartible o no sale del roster (ver hooks/useAgentRoster.js).
  const { byId: rosterById } = useAgentRoster()

  return (
    <div className="space-y-4">

      {/* Privacidad — ver concepto "Proyectos privados" */}
      <ProjectPrivacyToggle
        project={data.project}
        canEdit={canEditProject}
        onUpdated={updated => setData(prev => ({ ...prev, project: { ...prev.project, ...updated } }))}
      />

      {/* Marketing/Contenido prendidos o apagados para esta cuenta — va arriba
          porque decide qué más se ve en esta misma pestaña (sitio web,
          integraciones, el contenido del portal del cliente). */}
      <ProjectModulesToggle
        project={data.project}
        canEdit={canEditProject}
        onUpdated={updated => setData(prev => ({ ...prev, project: { ...prev.project, ...updated } }))}
      />

      {/* Servicios */}
      {(data.project.services?.length > 0 || authUser?.isAdmin) && (
        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Servicios</p>
            {authUser?.isAdmin && !editingServices && (
              <button
                onClick={onOpenServicesEdit}
                className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium"
              >
                Editar
              </button>
            )}
          </div>

          {editingServices && allServices ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {allServices.filter(s => s.active).map(s => (
                  <label key={s.id} className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={servicesDraft.includes(s.id)}
                      onChange={() => setServicesDraft(prev =>
                        prev.includes(s.id) ? prev.filter(id => id !== s.id) : [...prev, s.id]
                      )}
                      className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                    />
                    <span className="text-sm text-gray-700 dark:text-gray-300">{s.name}</span>
                  </label>
                ))}
                {allServices.filter(s => s.active).length === 0 && (
                  <p className="text-sm text-gray-400 dark:text-gray-500">No hay servicios creados todavía.</p>
                )}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  onClick={onSaveServices}
                  disabled={servicesSaving}
                  className="text-sm px-3 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
                >
                  {servicesSaving ? 'Guardando...' : 'Guardar'}
                </button>
                <button
                  onClick={() => setEditingServices(false)}
                  className="text-sm px-3 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : (data.project.services?.length ?? 0) > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {data.project.services.map(ps => (
                <span key={ps.service.id} className="text-xs bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 border border-primary-100 dark:border-primary-800 rounded-full px-2.5 py-0.5 font-medium">
                  {ps.service.name}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-gray-400 dark:text-gray-500 italic">Sin servicios asignados todavía.</p>
          )}
        </div>
      )}

      {/* Cliente — portal externo (informes + briefs + datos en vivo) */}
      <ClientPortalConfig
        projectId={data.project.id}
        canEdit={authUser?.isAdmin || (data.project.members ?? []).some(pm => pm.user.id === authUser?.id)}
        filesEnabled={data.project.filesEnabled !== false}
        contenidoEnabled={data.project.contenidoEnabled !== false}
        marketingEnabled={data.project.marketingEnabled !== false}
        whatsappEnabled={data.project.whatsappEnabled === true}
      />

      {/* Equipo */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">
            Equipo{(data.project.members?.length ?? 0) > 0 ? ` · ${data.project.members.length} persona${data.project.members.length !== 1 ? 's' : ''}` : ''}
          </p>
          {canEditProject && (
            <button
              onClick={onOpenTeamEdit}
              className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium"
            >
              Editar equipo
            </button>
          )}
        </div>
        {(data.project.members?.length ?? 0) === 0 ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">Sin personas en el equipo.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {data.project.members.map(pm => (
              <UserLink
                key={pm.user.id}
                userId={pm.user.id}
                as="div"
                className="flex items-center gap-2 pl-1 pr-3 py-1 rounded-full border border-gray-200 dark:border-gray-700 hover:border-primary-300 dark:hover:border-primary-700 cursor-pointer transition-colors"
              >
                <img src={avatarUrl(pm.user.avatar)} alt="" className="w-7 h-7 rounded-full object-cover" />
                <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{pm.user.name}</span>
                <RoleBadge userId={pm.user.id} />
              </UserLink>
            ))}
          </div>
        )}

        {(data.project.agents?.length ?? 0) > 0 && (
          <>
            <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide mt-4 mb-2">
              Agentes de IA · {data.project.agents.length}
            </p>
            <div className="flex flex-wrap gap-2">
              {data.project.agents.map(pa => (
                <AgentLink
                  key={pa.agent.id}
                  agentId={pa.agent.id}
                  as="div"
                  className="flex items-center gap-2 pl-1 pr-3 py-1 rounded-full border border-gray-200 dark:border-gray-700 hover:border-primary-300 dark:hover:border-primary-700 cursor-pointer transition-colors"
                >
                  <AgentAvatar agent={pa.agent} size="sm" />
                  <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{pa.agent.label || `Agente #${pa.agent.id}`}</span>
                  {pa.agent.teamRole && <RoleBadge role={pa.agent.teamRole} />}
                  <AgentShareActions agent={rosterById.get(pa.agent.id)} compact />
                </AgentLink>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Info del proyecto */}
      <ProjectInfoTab project={data.project} onSave={updated => setData(prev => ({ ...prev, project: { ...prev.project, ...updated } }))} />
    </div>
  )
}

export function TeamModal({
  data, allUsers, allAgents, teamQuery, setTeamQuery, syncTeam, syncAgents, teamSaving, teamError, authUser, onClose,
}) {
  const projectAgents = data.project.agents ?? []
  // Un admin saca a cualquiera; alguien del equipo puede sacar agentes y salir él, pero
  // no sacar a otra persona (el backend lo rechaza igual con TEAM_REMOVE_FORBIDDEN).
  const canRemovePerson = userId => authUser?.isAdmin || userId === authUser?.id
  function removePerson(userId) {
    // Salir de un proyecto privado deja sin acceso a la ficha: se confirma.
    if (userId === authUser?.id && !authUser?.isAdmin && data.project.isPrivate
      && !window.confirm('Es un proyecto privado: si salís del equipo dejás de verlo. ¿Salir igual?')) return
    syncTeam(data.project.members.filter(m => m.user.id !== userId).map(m => m.user))
  }
  const agentIds = projectAgents.map(pa => pa.agent.id)
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md flex flex-col max-h-[80vh]">

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b dark:border-gray-700 flex-shrink-0">
          <div>
            <h2 className="text-base font-bold text-gray-900 dark:text-white">Equipo del proyecto</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate max-w-xs">{data.project.name}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors ml-4">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5">
              <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
            </svg>
          </button>
        </div>

        <div className="flex flex-col gap-4 p-5 overflow-y-auto">

          {teamError && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-xl px-3 py-2">
              {teamError}
            </p>
          )}

          {/* Buscador */}
          <div className="relative">
            <input
              autoFocus
              value={teamQuery}
              onChange={e => setTeamQuery(e.target.value)}
              placeholder="Buscar persona por nombre..."
              className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 pr-9"
            />
            {teamQuery && (
              <button onClick={() => setTeamQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4">
                  <path d="M5.28 4.22a.75.75 0 0 0-1.06 1.06L6.94 8l-2.72 2.72a.75.75 0 1 0 1.06 1.06L8 9.06l2.72 2.72a.75.75 0 1 0 1.06-1.06L9.06 8l2.72-2.72a.75.75 0 0 0-1.06-1.06L8 6.94 5.28 4.22Z" />
                </svg>
              </button>
            )}
            {teamQuery && (() => {
              const currentIds = new Set(data.project.members.map(pm => pm.user.id))
              const suggestions = allUsers.filter(u =>
                !currentIds.has(u.id) && matchesSearch(u.name, teamQuery)
              )
              return (
                <div className="absolute left-0 right-0 top-full mt-1 z-10 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-lg overflow-hidden max-h-52 overflow-y-auto">
                  {suggestions.length === 0 ? (
                    <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-4">
                      {allUsers.filter(u => !currentIds.has(u.id)).length === 0
                        ? 'Todos los usuarios ya están en este proyecto'
                        : 'No se encontraron resultados'}
                    </p>
                  ) : suggestions.map(u => (
                    <div key={u.id} className="flex items-center justify-between px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700 border-b dark:border-gray-600 last:border-b-0 transition-colors">
                      <div>
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{u.name}</p>
                        <RoleBadge role={u.teamRole || u.role} userId={u.id} className="inline-block mt-0.5" />
                      </div>
                      <button
                        onClick={() => {
                          syncTeam([...data.project.members.map(pm => pm.user), u])
                          setTeamQuery('')
                        }}
                        disabled={teamSaving}
                        className="text-xs font-medium bg-primary-600 hover:bg-primary-700 text-white px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 flex-shrink-0 ml-3"
                      >
                        + Agregar
                      </button>
                    </div>
                  ))}
                </div>
              )
            })()}
          </div>

          {/* Miembros actuales */}
          <div>
            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">
              En el proyecto · {data.project.members.length} persona{data.project.members.length !== 1 ? 's' : ''}
            </p>
            {data.project.members.length === 0 ? (
              <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-4 border border-dashed border-gray-200 dark:border-gray-600 rounded-xl">
                Sin equipo asignado todavía
              </p>
            ) : (
              <div className="border border-gray-200 dark:border-gray-600 rounded-xl overflow-hidden">
                {data.project.members.map(pm => (
                  <div key={pm.user.id} className="flex items-center justify-between px-4 py-2.5 border-b dark:border-gray-600 last:border-b-0">
                    <div>
                      <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{pm.user.name}</p>
                      <RoleBadge role={pm.user.teamRole || pm.user.role} userId={pm.user.id} className="inline-block mt-0.5" />
                    </div>
                    {canRemovePerson(pm.user.id) && <button
                      onClick={() => removePerson(pm.user.id)}
                      disabled={teamSaving}
                      title={pm.user.id === authUser?.id ? 'Salir del proyecto' : 'Quitar del proyecto'}
                      className="text-gray-300 dark:text-gray-600 hover:text-red-500 transition-colors disabled:opacity-50 ml-3 flex-shrink-0"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                        <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                      </svg>
                    </button>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Agentes de IA del proyecto.
              Bloque aparte y no mezclado con las personas: es la misma etiqueta de
              equipo, pero un agente no es una persona y la lista de arriba lleva el rol
              de equipo de cada uno resuelto por userId. */}
          <div>
            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">
              Agentes de IA · {projectAgents.length}
            </p>
            {projectAgents.length > 0 && (
              <div className="border border-gray-200 dark:border-gray-600 rounded-xl overflow-hidden mb-2">
                {projectAgents.map(pa => (
                  <div key={pa.agent.id} className="flex items-center justify-between px-4 py-2.5 border-b dark:border-gray-600 last:border-b-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AgentAvatar agent={pa.agent} size="sm" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">{pa.agent.label || `Agente #${pa.agent.id}`}</p>
                        {pa.agent.user && <p className="text-xs text-gray-400 dark:text-gray-500">de {pa.agent.user.name}</p>}
                      </div>
                    </div>
                    <button
                      onClick={() => syncAgents(agentIds.filter(id => id !== pa.agent.id))}
                      disabled={teamSaving}
                      title="Quitar del proyecto"
                      className="text-gray-300 dark:text-gray-600 hover:text-red-500 transition-colors disabled:opacity-50 ml-3 flex-shrink-0"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                        <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}
            {(allAgents ?? []).filter(a => !agentIds.includes(a.id)).length === 0 ? (
              <p className="text-xs text-gray-400 dark:text-gray-500">
                {(allAgents ?? []).length === 0
                  ? 'Todavía no hay agentes de IA en el workspace.'
                  : 'Todos los agentes ya están en este proyecto.'}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {(allAgents ?? []).filter(a => !agentIds.includes(a.id)).map(a => (
                  <button
                    key={a.id}
                    onClick={() => syncAgents([...agentIds, a.id])}
                    disabled={teamSaving}
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-full border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-primary-400 hover:text-primary-700 dark:hover:text-primary-400 transition-colors disabled:opacity-50"
                  >
                    <AgentAvatar agent={a} size="xs" />
                    + {a.label || `Agente #${a.id}`}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t dark:border-gray-700 flex-shrink-0">
          <button
            onClick={onClose}
            className="w-full bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 font-medium rounded-xl py-2.5 text-sm transition-colors"
          >
            Listo
          </button>
        </div>
      </div>
    </div>
  )
}
