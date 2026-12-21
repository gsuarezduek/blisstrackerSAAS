const prisma = require('../../lib/prisma')
const { DEFAULT_TZ } = require('../../utils/dates')
const { monthStringInTz } = require('../../lib/timeMetrics')
const { createProject } = require('../../services/projects.service')
const { planTeamChange, teamWrites, notifyAddedMembers } = require('../../services/projectTeam.service')
const { isAdmin, canWrite } = require('../../lib/projectAccess')
const { revalidateChannelRooms } = require('../../lib/socket')
const { resolveProjectId, includeDetails } = require('./_shared')
const { releaseGoogleConnections, GOOGLE_INTEGRATION_TYPES } = require('../../services/googleRevoke.service')
const { purgeYouTubeData, hasYouTubeData } = require('../../services/youtubeRetention.service')
const { deleteImagesIfUnreferenced } = require('../../services/storageStats.service')
const { collectProjectObjectKeys } = require('../../services/storagePurge.service')
const objectStorage = require('../../services/objectStorage.service')

const OPEN_TASK_STATUSES = ['PENDING', 'IN_PROGRESS', 'PAUSED', 'BLOCKED']

function weekMondayStr(tz) {
  const safeZone = (tz && typeof tz === 'string' && tz.trim()) ? tz : DEFAULT_TZ
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: safeZone })
  const [y, m, d] = todayStr.split('-').map(Number)
  const today = new Date(y, m - 1, d)
  const dow = today.getDay()
  const daysToMonday = dow === 0 ? 6 : dow - 1
  const monday = new Date(today)
  monday.setDate(today.getDate() - daysToMonday)
  return monday.toISOString().slice(0, 10)
}

async function list(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const tz = req.workspace.timezone

    // Todos los integrantes del workspace ven todos los proyectos activos. La
    // membresía (ProjectMember) ya no filtra acá: el frontend la usa para separar
    // "Mis proyectos" (donde soy del equipo) de "Otros proyectos del workspace".
    const where = { active: true, workspaceId }

    const projects = await prisma.project.findMany({ where, orderBy: { name: 'asc' }, include: includeDetails })
    const projectIds = projects.map(p => p.id)
    if (projectIds.length === 0) return res.json([])

    const monday = weekMondayStr(tz)

    const [activeCounts, completedWeekRaw, starredRows, lastActivityRaw] = await Promise.all([
      prisma.task.groupBy({
        by: ['projectId', 'status'],
        where: { projectId: { in: projectIds }, status: { in: ['PENDING', 'IN_PROGRESS', 'PAUSED', 'BLOCKED'] } },
        _count: { _all: true },
      }),
      prisma.task.findMany({
        where: { projectId: { in: projectIds }, status: 'COMPLETED', workDay: { date: { gte: monday } } },
        select: { projectId: true },
      }),
      prisma.projectStar.findMany({
        where: { userId, projectId: { in: projectIds } },
        select: { projectId: true },
      }),
      // Última actividad de cada cuenta — última tarea creada (independiente de su estado).
      prisma.task.groupBy({
        by: ['projectId'],
        where: { projectId: { in: projectIds } },
        _max: { createdAt: true },
      }),
    ])

    const starredSet = new Set(starredRows.map(r => r.projectId))
    const lastActivityMap = Object.fromEntries(lastActivityRaw.map(r => [r.projectId, r._max.createdAt]))

    const countsMap = {}
    for (const row of activeCounts) {
      if (!countsMap[row.projectId]) countsMap[row.projectId] = {}
      countsMap[row.projectId][row.status] = row._count._all
    }
    for (const row of completedWeekRaw) {
      if (!countsMap[row.projectId]) countsMap[row.projectId] = {}
      countsMap[row.projectId].COMPLETED_WEEK = (countsMap[row.projectId].COMPLETED_WEEK ?? 0) + 1
    }

    // Proyectos privados (ver concepto "Proyectos privados"): el nombre NO es secreto
    // (sigue apareciendo en Mis Proyectos/Actividad), pero el resto del detalle
    // (equipo, servicios, links, canal de chat, conteos de tareas) solo lo ve el
    // equipo del proyecto o admin/owner — el resto del workspace recibe una versión
    // mínima con `locked: true`.
    const viewerIsAdmin = isAdmin(req)
    const result = projects.map(p => {
      const isMember = p.members.some(m => m.userId === userId)
      const hasAccess = viewerIsAdmin || isMember || !p.isPrivate
      if (!hasAccess) {
        // Los toggles de módulo viajan igual que en la ficha completa: no son
        // contenido del proyecto, y sin ellos su nombre seguía apareciendo en el
        // selector de Marketing/Contenido aunque el módulo esté apagado.
        return {
          id: p.id, name: p.name, active: p.active, isPrivate: true, locked: true, starred: false, taskCounts: null,
          marketingEnabled: p.marketingEnabled, contenidoEnabled: p.contenidoEnabled,
        }
      }
      return {
        ...p,
        locked: false,
        starred: starredSet.has(p.id),
        lastActivityAt: lastActivityMap[p.id] ?? null,
        taskCounts: {
          IN_PROGRESS:    countsMap[p.id]?.IN_PROGRESS    ?? 0,
          PENDING:        countsMap[p.id]?.PENDING        ?? 0,
          PAUSED:         countsMap[p.id]?.PAUSED         ?? 0,
          BLOCKED:        countsMap[p.id]?.BLOCKED        ?? 0,
          COMPLETED_WEEK: countsMap[p.id]?.COMPLETED_WEEK ?? 0,
        },
      }
    })

    res.json(result)
  } catch (err) { next(err) }
}

// PATCH /api/projects/:id/star — destaca/quita destacado del proyecto para el
// usuario actual (preferencia personal). Devuelve { starred }.
async function toggleStar(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })

    const key = { projectId_userId: { projectId, userId } }
    const existing = await prisma.projectStar.findUnique({ where: key })
    if (existing) {
      await prisma.projectStar.delete({ where: key })
      return res.json({ starred: false })
    }
    await prisma.projectStar.create({ data: { projectId, userId } })
    res.json({ starred: true })
  } catch (err) { next(err) }
}

async function getMembers(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id = await resolveProjectId(req.params.id, workspaceId)
    if (!id) return res.status(404).json({ error: 'Proyecto no encontrado' })

    // Lectura abierta a cualquier integrante del workspace (el proyecto ya está
    // scopeado por workspaceId vía resolveProjectId).
    const members = await prisma.projectMember.findMany({
      where: { projectId: id },
      include: { user: { select: { id: true, name: true, avatar: true } } },
      orderBy: { user: { name: 'asc' } },
    })
    res.json(members.map(m => m.user))
  } catch (err) { next(err) }
}

async function listAll(req, res, next) {
  try {
    const projects = await prisma.project.findMany({
      where: { workspaceId: req.workspace.id },
      orderBy: { name: 'asc' },
      include: includeDetails,
    })
    res.json(projects)
  } catch (err) { next(err) }
}

async function create(req, res, next) {
  try {
    const { name, serviceIds = [], memberIds = [], agentIds = [], websiteUrl } = req.body
    if (!name) return res.status(400).json({ error: 'Nombre requerido' })

    // Lo que se personaliza en el popup de alta: qué secciones usa la cuenta, si
    // nace privada y si tiene abono de horas. Todo opcional — sin nada, el proyecto
    // sale con los defaults de `createProject`.
    const { marketingEnabled, contenidoEnabled, briefsEnabled, isPrivate, hoursEnabled, monthlyHours } = req.body
    if (monthlyHours !== undefined && monthlyHours !== null && monthlyHours !== '') {
      const h = Number(monthlyHours)
      if (!Number.isInteger(h) || h < 0) return res.status(400).json({ error: 'monthlyHours debe ser un entero positivo' })
    }

    const project = await createProject({
      workspaceId: req.workspace.id,
      name,
      creatorId: req.user.userId, // el creador siempre queda como miembro
      serviceIds,
      memberIds,
      agentIds,
      websiteUrl: typeof websiteUrl === 'string' && websiteUrl.trim() ? websiteUrl.trim() : undefined,
      settings: { marketingEnabled, contenidoEnabled, briefsEnabled, isPrivate, hoursEnabled, monthlyHours },
      include: includeDetails,
    })
    res.status(201).json(project)
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Proyecto ya existe' })
    next(err)
  }
}

async function update(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    const { name, active, serviceIds, memberIds, agentIds, websiteUrl, connections, monthlyHours } = req.body
    const data = {}
    if (name        !== undefined) data.name       = name

    // Un único fetch del estado actual, reusado por `active` (transición de lostAt)
    // y por `monthlyHours` (para saber si cambió y desde qué timezone historizarlo).
    const needsCurrent = active !== undefined || monthlyHours !== undefined
    const cur = needsCurrent
      ? await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { active: true, monthlyHours: true, timezone: true } })
      : null

    // El canal de Chat del proyecto sigue automáticamente el estado `active`:
    // se archiva al desactivar, se desarchiva al reactivar — mismo criterio que
    // "nuevo proyecto → nuevo canal" (ensureProjectChannel en projects.service.js).
    // Solo en la transición real (no al re-guardar el mismo valor).
    let chatChannelWrite = null
    if (active      !== undefined) {
      data.active = active
      // Marca/limpia la fecha de baja solo en la transición (no pisa la original si se re-guarda inactivo).
      if (cur) {
        if (cur.active && active === false)      data.lostAt = new Date()
        else if (!cur.active && active === true) data.lostAt = null
        if (cur.active !== active) {
          chatChannelWrite = prisma.chatChannel.updateMany({
            where: { projectId, kind: 'project' },
            data: { archived: !active },
          })
        }
      }
    }
    if (websiteUrl  !== undefined) data.websiteUrl = websiteUrl || null
    if (connections !== undefined) data.connections = typeof connections === 'string' ? connections : JSON.stringify(connections)

    // Historiza el cambio: el valor nuevo aplica desde el mes calendario en curso
    // (timezone del proyecto) en adelante; los meses ya cerrados conservan el
    // valor que estaba vigente entonces (ver ProjectMonthlyHoursLog).
    let monthlyHoursLogWrite = null
    if (monthlyHours !== undefined) {
      if (monthlyHours === null || monthlyHours === '') {
        data.monthlyHours = null
      } else {
        const h = Number(monthlyHours)
        if (!Number.isInteger(h) || h < 0) return res.status(400).json({ error: 'monthlyHours debe ser un entero positivo' })
        data.monthlyHours = h
      }
      if (cur && cur.monthlyHours !== data.monthlyHours) {
        const effectiveFrom = monthStringInTz(new Date(), cur.timezone)
        monthlyHoursLogWrite = prisma.projectMonthlyHoursLog.upsert({
          where: { projectId_effectiveFrom: { projectId, effectiveFrom } },
          update: { monthlyHours: data.monthlyHours },
          create: { projectId, effectiveFrom, monthlyHours: data.monthlyHours },
        })
      }
    }

    if (serviceIds !== undefined) {
      await prisma.projectService.deleteMany({ where: { projectId } })
      data.services = { create: serviceIds.map(serviceId => ({ serviceId: Number(serviceId) })) }
    }
    // Equipo (personas y agentes): mismo criterio que PUT /:id/team, en
    // services/projectTeam.service.js. Acá quien llama siempre es admin/owner.
    const teamPlan = (memberIds !== undefined || agentIds !== undefined)
      ? await planTeamChange({
          projectId, workspaceId, actorId: req.user.userId, actorIsAdmin: true, memberIds, agentIds,
        })
      : null
    const teamOps = teamPlan ? teamWrites(projectId, teamPlan) : []

    // Las escrituras del equipo van ANTES del update para que el include del proyecto
    // devuelto ya las refleje.
    const projectUpdate = prisma.project.update({
      where: { id: projectId },
      data,
      include: includeDetails,
    })
    // Las carpetas de agentes vinculadas muestran el nombre del proyecto en vivo, pero
    // guardan una copia para cuando el proyecto ya no exista (AgentFolder.project es
    // SetNull): se mantiene al día acá, así la carpeta queda con el último nombre.
    const folderRenameWrite = typeof name === 'string' && name.trim()
      ? prisma.agentFolder.updateMany({ where: { projectId }, data: { name: name.trim().slice(0, 80) } })
      : null
    const extraWrites = [monthlyHoursLogWrite, chatChannelWrite, folderRenameWrite].filter(Boolean)
    const project = (teamOps.length + extraWrites.length) > 0
      ? (await prisma.$transaction([...teamOps, projectUpdate, ...extraWrites]))[teamOps.length]
      : await projectUpdate

    if (teamPlan) {
      await notifyAddedMembers({ plan: teamPlan, actorId: req.user.userId, workspaceId, projectId, projectName: project.name })
      if (teamPlan.removeMemberIds.length) revalidateChannelRooms({ projectId }).catch(err => console.error('[socket] revalidateChannelRooms:', err.message))
    }

    res.json(project)
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Proyecto no encontrado' })
    next(err)
  }
}

/**
 * PUT /api/projects/:id/team — body { memberIds?, agentIds? }, cada uno la lista
 * completa (la que llega ES el equipo). A diferencia del PUT /:id, que es solo de
 * admin, esto lo puede hacer también cualquiera que ya sea del equipo del proyecto:
 * sumar personas y agentes, sacar agentes y salir uno mismo. Sacar a otra persona
 * sigue siendo de admin/owner (403 TEAM_REMOVE_FORBIDDEN, ver projectTeam.service.js).
 *
 * En un proyecto privado, alguien de afuera ya recibe 403 en el router.param de
 * projects.routes.js; el chequeo de acá cubre a los proyectos no privados, donde
 * cualquiera del workspace pasa ese gate.
 */
async function updateTeam(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = req.project?.id ?? await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) {
      return res.status(403).json({
        error: 'Solo quienes ya son del equipo del proyecto (o un admin) pueden sumar personas o agentes.',
        code:  'TEAM_EDIT_FORBIDDEN',
      })
    }

    const { memberIds, agentIds } = req.body ?? {}
    if (memberIds === undefined && agentIds === undefined) {
      return res.status(400).json({ error: 'Mandá memberIds y/o agentIds' })
    }
    if ((memberIds !== undefined && !Array.isArray(memberIds)) || (agentIds !== undefined && !Array.isArray(agentIds))) {
      return res.status(400).json({ error: 'memberIds y agentIds tienen que ser listas de ids' })
    }

    const actorId = req.user.userId
    const plan = await planTeamChange({
      projectId, workspaceId, actorId, actorIsAdmin: isAdmin(req), memberIds, agentIds,
    })
    const ops = teamWrites(projectId, plan)
    if (ops.length) await prisma.$transaction(ops)

    const project = await prisma.project.findUnique({ where: { id: projectId }, include: includeDetails })
    if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })

    await notifyAddedMembers({ plan, actorId, workspaceId, projectId, projectName: project.name })
    // Quien salió del equipo de un proyecto privado deja de recibir su canal en vivo.
    if (plan.removeMemberIds.length) revalidateChannelRooms({ projectId }).catch(err => console.error('[socket] revalidateChannelRooms:', err.message))
    res.json(project)
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ error: err.message, code: err.code })
    next(err)
  }
}

/**
 * DELETE /api/projects/:id
 * Borrado definitivo — solo permitido sobre un proyecto ya desactivado (extra
 * salvaguarda: primero hay que "Desactivar" desde la lista, después "Eliminar
 * definitivamente" aparece en el Archivo). Irreversible.
 *
 * La mayoría de las ~40 relaciones a Project tienen onDelete: Cascade en el schema
 * y las resuelve Postgres solas al borrar la fila. Un puñado NO cascadea (quedaría
 * un 23503 de FK) y hay que resolverlo a mano antes: Task (RESTRICT — sus propios
 * hijos como comments/sessions sí cascadean desde Task), ProjectService y
 * ProjectMember (join tables RESTRICT), y Notification/ApifyUsageLog (FK opcional
 * sin onDelete — se pisan a null en vez de borrar, para no perder el texto de
 * notificaciones ya autocontenidas ni el histórico de uso de Apify).
 */
async function remove(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId = await resolveProjectId(req.params.id, workspaceId)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })

    const project = await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { active: true, name: true } })
    if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (project.active) {
      return res.status(400).json({ error: 'Desactivá el proyecto antes de eliminarlo definitivamente', code: 'PROJECT_ACTIVE' })
    }

    // Integraciones de Google del proyecto: se sueltan antes (revocando en Google la
    // cuenta que no siga conectada en otro lado). Sus datos importados, incluidos los
    // de YouTube, se van por cascade con el proyecto.
    const googleIntegrations = await prisma.projectIntegration.findMany({
      where: { projectId, type: { in: GOOGLE_INTEGRATION_TYPES } }, select: { id: true },
    })
    if (googleIntegrations.length) {
      await releaseGoogleConnections({ integrationIds: googleIntegrations.map(i => i.id) })
        .catch(err => console.error(`[projects.remove] No se pudieron soltar las integraciones de Google de ${projectId}:`, err.message))
    }
    // Las miniaturas de YouTube copiadas no caen por cascade: se borran ya.
    if (await hasYouTubeData(projectId)) {
      const imageIds = await purgeYouTubeData({ projectId, workspaceId })
      await deleteImagesIfUnreferenced(imageIds).catch(err => console.error('[projects.remove] Imágenes de YouTube:', err.message))
    }

    // Los archivos (Nube, Contenido, adjuntos del chat) se van de la base por
    // cascade, pero no de R2. Las keys se juntan antes de borrar las filas y los
    // objetos se borran recién cuando la transacción confirmó.
    const objectKeys = await collectProjectObjectKeys(projectId)

    await prisma.$transaction(async (tx) => {
      const tasks = await tx.task.findMany({ where: { projectId }, select: { id: true } })
      const taskIds = tasks.map(t => t.id)

      if (taskIds.length > 0) {
        await tx.notification.updateMany({ where: { taskId: { in: taskIds } }, data: { taskId: null } })
      }
      await tx.notification.updateMany({ where: { projectId }, data: { projectId: null } })
      await tx.apifyUsageLog.updateMany({ where: { projectId }, data: { projectId: null } })

      await tx.projectService.deleteMany({ where: { projectId } })
      await tx.projectMember.deleteMany({ where: { projectId } })
      await tx.task.deleteMany({ where: { projectId } })

      await tx.project.delete({ where: { id: projectId } })
    })

    if (objectKeys.length) {
      const { deleted } = await objectStorage.deleteObjects(objectKeys)
      if (deleted < objectKeys.length) {
        console.warn(`[projects.remove] Proyecto ${projectId}: ${objectKeys.length - deleted} de ${objectKeys.length} objetos de R2 no se pudieron borrar`)
      }
    }

    res.json({ ok: true })
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Proyecto no encontrado' })
    next(err)
  }
}

// PATCH /api/projects/:id/privacy — body { isPrivate }. Lo puede marcar/desmarcar
// cualquier integrante del equipo del proyecto o admin/owner (el router.param de
// projects.routes.js ya bloquea a cualquier otro para des-privatizar; acá se
// vuelve a chequear porque marcar PRIVADO por primera vez pasa por un proyecto
// que todavía es público, así que ese gate no alcanza a cubrir ese caso). Al
// marcarlo privado valida que nadie ajeno al equipo tenga tareas ABIERTAS en el
// proyecto — si hay, 409 con el detalle para resolverlo a mano antes de reintentar.
async function setPrivacy(req, res, next) {
  try {
    const projectId = req.project?.id ?? await resolveProjectId(req.params.id, req.workspace.id)
    if (!projectId) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!(await canWrite(req, projectId))) {
      return res.status(403).json({ error: 'Necesitás ser del equipo del proyecto (o admin/owner) para cambiar esto' })
    }

    const isPrivate = !!req.body?.isPrivate

    if (isPrivate) {
      const [openTasks, members] = await Promise.all([
        prisma.task.findMany({
          where: { projectId, status: { in: OPEN_TASK_STATUSES } },
          select: { userId: true, user: { select: { id: true, name: true } } },
        }),
        prisma.projectMember.findMany({ where: { projectId }, select: { userId: true } }),
      ])
      const memberIds = new Set(members.map(m => m.userId))
      const offenders = new Map()
      for (const t of openTasks) {
        if (memberIds.has(t.userId)) continue
        const cur = offenders.get(t.userId) ?? { id: t.user.id, name: t.user.name, taskCount: 0 }
        cur.taskCount += 1
        offenders.set(t.userId, cur)
      }
      if (offenders.size > 0) {
        return res.status(409).json({
          error: 'Hay personas con tareas abiertas en este proyecto que no son del equipo. Agregalas al equipo, reasigná sus tareas a otra persona o cerralas antes de marcarlo privado.',
          code: 'PRIVATE_BLOCKED_BY_TASKS',
          users: Array.from(offenders.values()),
        })
      }
    }

    const project = await prisma.project.update({ where: { id: projectId }, data: { isPrivate }, include: includeDetails })
    // El canal del proyecto deja de ser de todos: quien lo tenía abierto sin ser del
    // equipo sale de la sala.
    if (isPrivate) revalidateChannelRooms({ projectId }).catch(err => console.error('[socket] revalidateChannelRooms:', err.message))
    res.json({ ...project, locked: false, starred: false })
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Proyecto no encontrado' })
    next(err)
  }
}

module.exports = { list, listAll, create, update, updateTeam, remove, getMembers, toggleStar, setPrivacy }
