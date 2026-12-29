# API routes — referencia completa

> Parte de la documentación modular de BlissTracker. No se carga automáticamente en cada sesión de Claude Code — este archivo se lee bajo demanda cuando la tarea toca este módulo. Índice completo en `CLAUDE.md` (raíz).

### API routes summary
```
POST   /api/auth/login
POST   /api/auth/handoff                 # { token } → { code } de un solo uso (60s) para cruzar de dominio
POST   /api/auth/handoff/exchange        # { code } → { token }; el code se quema
POST   /api/auth/google
GET    /api/auth/me
POST   /api/auth/mfa/verify              # paso 2 del login con 2FA: { mfaToken, code } → la misma respuesta que /login sin 2FA
POST   /api/auth/forgot-password
POST   /api/auth/reset-password          # con 2FA activo exige `code`; sin él responde 401 MFA_REQUIRED

GET    /api/profile
PATCH  /api/profile
PATCH  /api/profile/avatar
PATCH  /api/profile/preferences          # weeklyEmailEnabled, dailyInsightEnabled, insightMemoryEnabled, taskQualityEnabled
                                         # PATCH /api/profile además acepta legajoData (campos custom del legajo → WorkspaceMember.legajoData)

# Legajo (formulario configurable de datos personales)
GET    /api/legajo/fields                 # config efectiva de campos (cualquier miembro)
PUT    /api/legajo/fields                 # admin: reemplaza config { fields, legajoEnabled }
POST   /api/profile/weekly-email/send    # trigger test email immediately
POST   /api/profile/change-password      # revoca las sesiones ya emitidas y devuelve un token nuevo para esta pestaña
POST   /api/profile/google-link-token    # { password } — la contraseña confirma antes de vincular Google
DELETE /api/profile/connect-google       # { password }

# Segundo factor (2FA) — autoadministración, opt-in personal (mfa.controller.js)
GET    /api/profile/mfa                   # { mfaEnabled, mfaPendingSetup, confirmedAt, recoveryCodesLeft }
POST   /api/profile/mfa/setup             # { password } → { qr, secret, otpauthUri }; guarda el secret cifrado, NO activa
POST   /api/profile/mfa/confirm           # { code } → activa + devuelve los 10 códigos de recuperación (única vez)
POST   /api/profile/mfa/disable           # { password, code } — pide los dos factores
POST   /api/profile/mfa/recovery-codes    # { password } → regenera los 10, invalida los anteriores

# Workspace
POST   /api/workspaces                    # crear workspace: registro público SOLO de cuenta nueva (email existente → 409 ACCOUNT_EXISTS), o adicional con sesión; rate limit 15/15 min
GET    /api/workspaces/info               # info pública (no auth, usa X-Workspace header)
GET    /api/workspaces/mine              # workspaces del usuario autenticado
GET    /api/workspaces/current
PATCH  /api/workspaces/current           # admin: editar nombre, timezone, datos de empresa, brandColors, brandFonts
GET    /api/workspaces/current/members
PUT    /api/workspaces/current/members/:userId        # admin: editar teamRole, memberRole
GET    /api/workspaces/current/members/:userId/pending-tasks   # admin: tareas sin completar (diálogo de desactivar)
GET    /api/workspaces/current/members/:userId/eos-ownership   # admin: lo abierto a cargo en EOS { rocks, issues, todos, metrics, seats } (lib/eosOwnership.js)
PATCH  /api/workspaces/current/members/:userId/toggle-active   # body al desactivar: { taskAction?, reassignToUserId?, eosReassignToUserId? (id | null = sin responsable; ausente = no toca EOS) }
POST   /api/workspaces/current/invitations            # admin: invitar por email
GET    /api/workspaces/current/invitations
DELETE /api/workspaces/current/invitations/:id
GET    /api/workspaces/invitations/:token             # info pública de invitación
POST   /api/workspaces/join                           # aceptar invitación
GET    /api/workspaces/current/deletion-request
POST   /api/workspaces/current/deletion-request      # owner: programar eliminación (48h)
DELETE /api/workspaces/current/deletion-request      # admin: cancelar eliminación
GET    /api/workspaces/current/content-retention     # admin: limpieza anual de Contenido en curso (o resumen de la última)
POST   /api/workspaces/current/content-retention/projects/:projectId/download-link  # admin: { part } → link al ZIP (token 15 min)
POST   /api/workspaces/current/content-retention/projects/:projectId/purge          # admin: "Borrar ahora"
GET    /api/public/content-retention/zip?token=…     # sin sesión: el ZIP de una parte (token de propósito acotado)
POST   /api/workspaces/current/logo                  # admin: subir logo (multipart image, max 5MB)
DELETE /api/workspaces/current/logo                  # admin: eliminar logo
POST   /api/workspaces/current/banner                # admin: subir banner (multipart image, max 5MB)
DELETE /api/workspaces/current/banner                # admin: eliminar banner
GET    /api/workspaces/current/features              # admin: listar feature flags habilitados + opt-out state
PATCH  /api/workspaces/current/features/:key         # admin: toggle opt-out de un feature flag
GET    /api/workspaces/current/module-access         # admin: acceso por rol resuelto de los 4 módulos (ventas/marketing/contenido/rrhh) — EOS/Gamification no aplican, admin-only fijo
PATCH  /api/workspaces/current/module-access/:key     # admin: { allMembers, roles } — actualiza el acceso de un módulo

GET    /api/workdays/today                           # ?userId= ajeno = solo lectura, admin/owner-only (no crea/reabre ni materializa nada para esa persona)
POST   /api/workdays/finish

POST   /api/tasks
PATCH  /api/tasks/:id/start
PATCH  /api/tasks/:id/pause
PATCH  /api/tasks/:id/resume
PATCH  /api/tasks/:id/complete
PATCH  /api/tasks/:id/block
PATCH  /api/tasks/:id/unblock            # body { reply? } (solo tareas de agente: queda como comentario). Una tarea de agente destrabada desde la app vuelve PAUSED (no IN_PROGRESS) y se marca como novedad para el agente
PATCH  /api/tasks/:id/star
PATCH  /api/tasks/:id/add-to-today
PATCH  /api/tasks/:id/bring-to-today      # adelantar una tarea futura a hoy
PATCH  /api/tasks/:id/schedule            # programar para otro día { date } (pendiente/pausada, solo el responsable)
PATCH  /api/tasks/:id/move-to-backlog
PATCH  /api/tasks/:id/due-date            # { dueDate: 'YYYY-MM-DD' | null } — responsable, quien delegó o admin; avisa a la otra parte
PATCH  /api/tasks/:id?scope=series        # editar: scope=series actualiza la serie recurrente
DELETE /api/tasks/:id?scope=series        # borrar: scope=series elimina toda la serie recurrente
POST   /api/tasks  body: { ..., scheduledFor?, recurrence? }  # tarea futura / recurrente
POST   /api/tasks  body: { ..., executor?: 'agent'|'user', agentId? }  # executor:'agent' = la ejecuta un agente (solo para uno mismo)
GET    /api/tasks/rewrite-suggestions    # coach GTD: sugerencias pendientes para reformular mis tareas vagas (las genera el insight diario)
POST   /api/tasks/rewrite-suggestions/:id/apply    # "Usar este texto": renombra la tarea, devuelve { task }
POST   /api/tasks/rewrite-suggestions/:id/dismiss  # "Está bien así": no se vuelve a marcar
GET    /api/tasks/agent-queue            # tareas de agente abiertas de la persona (vía MCP: las de ese agente + las delegadas a cualquiera); materializa recurrentes sin reabrir la jornada. Filtros: ?mine=true (solo las del nombre declarado + las sin dueño), ?from/?to (ventana de fechas; `to` default hoy — subirlo destapa lo programado a futuro)
PATCH  /api/tasks/:id/agent?scope=series # body { executor:'agent'|'user', agentId? } — delegar a mi agente / devolver; no sobre tareas en curso ni completadas
GET    /api/tasks/agent-updates          # solo MCP. Bandeja de novedades del agente: ?markSeen=false solo lee. kind 'completed' (tareas que creó y completaron) | 'unblocked' | 'comment' (lo que la persona le dejó en sus tareas)
PATCH  /api/tasks/:id/working-on         # solo MCP. Deja lista una tarea planificada para que el agente la tome; devuelve { task, next: 'start'|'resume'|'unblock'|'none' }
PATCH  /api/tasks/:id/logged-at          # solo MCP, solo tareas de AGENTE ya completadas. body { date } — reubica jornada + completedAt (+ startedAt y sesiones, por el mismo delta) en ese día. Tope: el 1° del mes en curso; nunca una fecha futura
GET    /api/tasks/search                 # ?q=&projectId=&status=(coma|open)&executor=user|agent|any&userId=&from=&to=&take= — filas livianas, newest-first. `q` se parte en palabras (AND, cualquier orden) y tolera tildes (lib/textSearch.js). Otra persona requiere admin/owner; los privados ajenos quedan afuera
GET    /api/tasks/completed              # ?skip=N&before=YYYY-MM-DD, 10/page
PATCH  /api/tasks/:id/duration           # task owner or admin
DELETE /api/tasks/:id
GET    /api/tasks/:id/comments
POST   /api/tasks/:id/comments
POST   /api/tasks/:id/comments/:commentId/reactions  # body { emoji }, toggle por (comentario, usuario, emoji)
GET    /api/tasks/:id/attachments                    # adjuntos linkeados (ProjectFile ya confirmados)
POST   /api/tasks/:id/attachments/presign            # { name, mimeType, sizeBytes } — carpeta "Tareas/<mes>/<tarea>" resuelta sola
POST   /api/tasks/:id/attachments/direct             # { name, content | contentBase64 | url, mimeType? } — sube desde el servidor (agentes vía MCP), hasta 25MB por url
POST   /api/tasks/:id/attachments/:fileId/confirm    # valida tamaño real + magic bytes, crea el vínculo TaskFile
DELETE /api/tasks/:id/attachments/:fileId            # saca el vínculo (el archivo sigue en Archivos del proyecto)
GET    /api/tasks/:id/checklist                      # subtareas (TaskChecklistItem) — el detalle las pide acá porque no todo taskInclude las trae
POST   /api/tasks/:id/checklist                      # { text } — un text de varias líneas entra como varias subtareas (tope 20 por tarea)
POST   /api/tasks/:id/checklist/from-template        # { templateId } — copia los pasos de una ChecklistTemplate del MISMO proyecto al final, sin tildar; si no entran en el tope de 20 → 400 sin agregar ninguno
PATCH  /api/tasks/:id/checklist/reorder              # { ids: [...] } — orden manual (lo usa el arrastre del checklist); los ítems que no vinieron en ids van al final
PATCH  /api/tasks/:id/checklist/:itemId              # { done? , text? } — tildar/destildar o editar el texto
DELETE /api/tasks/:id/checklist/:itemId              # borra la subtarea
POST   /api/tasks/:id/checklist/:itemId/to-task      # "Convertir en tarea": crea una Task real en el mismo proyecto y saca el ítem

# Agentes IA — la ENTIDAD (lectura para cualquier miembro del workspace; nunca devuelve
# credenciales: ni tokenHash ni webhookUrl/webhookSecret — ver agentes-ia.md)
GET    /api/agents                       # roster del workspace (no revocados). ?mine=true → solo los propios
GET    /api/agents/:id                   # ficha: identidad, dueño, proyectos, summary día/semana/mes, tareas abiertas, canales como booleanos (solo dueño/admin)
GET    /api/agents/:id/completed         # ?period=day|week|month&date=YYYY-MM-DD
PATCH  /api/agents/:id                   # dueño o admin/owner. body { label?, color?, teamRole?, description?, shareable?, shareUrl? (solo https; '' borra) } — campos independientes; color '' vuelve al derivado del nombre
POST   /api/agents/:id/rotate            # solo el dueño: credencial nueva en la MISMA fila (conserva nombre, proyectos e historial). Devuelve el token en claro UNA sola vez

# Agentes IA — la CREDENCIAL y sus canales (self-service, cada uno gestiona SOLO los propios)
GET    /api/mcp-tokens
GET    /api/mcp-tokens/guide             # la guía que reciben los agentes (INSTRUCTIONS + cada sección de bliss_guide, mcp/guide.js#guideForPeople), para Preferencias → Agentes IA; cualquier miembro
POST   /api/mcp-tokens                   # body { label?, folderId? } — devuelve el token en claro UNA sola vez; con folderId nace en esa carpeta (y en el equipo de su proyecto)
POST   /api/mcp-tokens/:id/duplicate     # { label?, folderId? } — solo el dueño, agente vivo: copia config (secret de webhook nuevo, sin shareUrl ni proyectos); devuelve el token en claro UNA vez
POST   /api/mcp-tokens/bulk-revoke       # { agentIds } — revoca varios propios; todo o nada (un ajeno → 404)
POST   /api/mcp-tokens/bulk-move         # { agentIds, folderId: number|null } — mueve varios propios con las reglas de equipo de las carpetas
PATCH  /api/mcp-tokens/:id/revoke        # soft-revoke: la fila queda (conserva el historial)
DELETE /api/mcp-tokens/:id               # borra la fila. SOLO si ya está revocado (400 si está activo). No borra su trabajo: las FKs son SetNull → queda como "Agente eliminado". GET / devuelve `historyCount` para poder avisarlo antes
PATCH  /api/mcp-tokens/:id               # body { workReminderMins? , webhookUrl? , wakeEnabled? , folderId? (null = Sin carpeta) } — campos independientes; webhookUrl '' saca el webhook y su secret
GET    /api/mcp-tokens/wake-config       # { configured, model, defaultModel, apiUrl, defaultApiUrl, providers, canEdit } — la API key nunca se devuelve
PUT    /api/mcp-tokens/wake-config       # admin/owner. body { apiKey?, model?, apiUrl? } — apiKey '' borra la guardada (se guarda cifrada); apiUrl '' vuelve al default (xAI) y se valida con assertPublicUrl (sale del servidor con la API key en el header)
GET    /api/agent-folders                # mis carpetas de agentes (archivadas incluidas): project { id, name, active }, agentCount (vivos), viaFolderCount (los que saldrían del equipo)
POST   /api/agent-folders                # { name?, projectId? } — vinculada toma el nombre del proyecto; 403 FOLDER_LINK_FORBIDDEN si no sos del equipo (ni admin); 409 nombre/proyecto repetido
PATCH  /api/agent-folders/:id            # { name?, projectId?: number|null, sortOrder?, archived? } — vincular/desvincular/archivar aplican entrada/salida del equipo
DELETE /api/agent-folders/:id            # sus agentes pasan a "Sin carpeta"; devuelve { ok, removedFromTeam }
POST   /api/agent-folders/:id/agents     # { agentIds } — mover en bloque (solo agentes propios; ajenos → 404)

GET    /api/projects                     # todos los proyectos activos del workspace (incluye starred del usuario)
PUT    /api/projects/:id                 # admin: editar nombre, websiteUrl, connections, serviceIds, memberIds, agentIds (lista completa del equipo, aplicada como diff vía projectTeam.service.js)
PUT    /api/projects/:id/team            # { memberIds?, agentIds? } — admin/owner o miembro del equipo; un miembro no saca a otras personas (403 TEAM_REMOVE_FORBIDDEN)
PATCH  /api/projects/:id/star            # toggle destacado del proyecto para el usuario actual (preferencia personal)
GET    /api/projects/:id/members
GET    /api/projects/:id/tasks           # { project, byUser, byAgent, activeCount, activeLimit } — las tareas de agente van en byAgent, NO dentro de byUser
GET    /api/projects/:id/completed       # ?skip=N&from=&to=&userId=&agentId= (agentId filtra por EJECUTOR)
PATCH  /api/projects/:id/modules                          # prende/apaga Marketing, Contenido y Briefs PARA ESTE PROYECTO { marketingEnabled?, contenidoEnabled?, briefsEnabled? } — clave ausente = sin cambios, devuelve las tres; admin/owner o miembro del proyecto
PUT    /api/projects/:id/links                            # reemplaza la lista completa (alta, edición y baja de un link pasan por acá) — admin/owner o miembro del proyecto
GET    /api/projects/:id/accesos                          # credenciales del proyecto, sin password/2FA (hasPassword/hasTwofa) + createdBy/updatedBy — cualquier miembro del workspace
POST   /api/projects/:id/accesos                          # alta { account?, username?, password?, twofa?, extra? } (al menos uno); password/2FA se guardan cifrados
PATCH  /api/projects/:id/accesos/:accessId                # edita: clave ausente = sin cambios, '' = borra el campo, valor = lo reemplaza
DELETE /api/projects/:id/accesos/:accessId
GET    /api/projects/:id/accesos/:accessId/reveal         # ?field=password|twofa — descifra UN dato y lo registra en el historial
GET    /api/projects/:id/accesos/logs                     # historial: ?type=changes|reveals|all, ?accessId=, ?limit= (máx 100). Nunca devuelve valores, solo qué campo cambió
GET    /api/projects/:id/checklist-templates         # plantillas de subtareas del proyecto { templates: [{ id, name, items[], createdBy, canDelete }] } — cualquier miembro
POST   /api/projects/:id/checklist-templates         # { name, items } (array o texto de varias líneas); nombre repetido en el proyecto → 409; tope 30
PATCH  /api/projects/:id/checklist-templates/:templateId  # { name?, items? } — cualquier miembro
DELETE /api/projects/:id/checklist-templates/:templateId  # solo quien la creó o admin/owner; no toca los checklists que ya la usaron
GET    /api/projects/:id/situation                   # hojas de la Situación de la cuenta, la más nueva primero (isCurrent, canDelete) — cualquier miembro del workspace
POST   /api/projects/:id/situation                   # hoja nueva { content }; la anterior pasa al historial y se cortan sus conexiones colaborativas. Vacía solo desde la app (agente → 400); si la actual ya está vacía devuelve esa (200)
PATCH  /api/projects/:id/situation/:entryId          # reemplaza el texto de la hoja actual { content } sobre el documento colaborativo vivo (Hocuspocus); sobre una anterior → 409 (solo lectura)
DELETE /api/projects/:id/situation/:entryId          # admin/owner o quien creó la hoja
GET    /api/projects/:id/briefs           # lista briefs del proyecto (cualquier miembro del workspace)
PUT    /api/projects/:id/briefs/:type     # upsert respuestas de un brief (admin/owner o miembro del proyecto)
DELETE /api/projects/:id/briefs/:type     # elimina el brief (mismo criterio de escritura)
GET    /api/projects/:id/client-portal[?counts=1]             # config del portal de cliente + contactos (+ cuánto hay cargado por sección)
PUT    /api/projects/:id/client-portal                       # upsert completo (crear el portal)
PATCH  /api/projects/:id/client-portal                       # solo lo que viene: slug, active, contentEnabled, show*, whatsappEnabled, liveSections
DELETE /api/projects/:id/client-portal                        # elimina el portal (corta el acceso del cliente)
GET    /api/projects/:id/client-portal/contacts               # lista contactos autorizados
POST   /api/projects/:id/client-portal/contacts               # agrega contacto { email, name?, canApprove?, whatsappInbox?, whatsappBot? }
PATCH  /api/projects/:id/client-portal/contacts/:cid          # { name?, canApprove?, active?, whatsappInbox?, whatsappBot? }
DELETE /api/projects/:id/client-portal/contacts/:cid
GET    /api/projects/:id/meetings                            # lista reuniones + miembros (cualquier miembro del workspace)
POST   /api/projects/:id/meetings                            # crea reunión (date?, type?) — admin/owner o miembro del proyecto
PATCH  /api/projects/:id/meetings/:mid                       # edita reunión (date?, type?, notes?)
DELETE /api/projects/:id/meetings/:mid                       # elimina reunión (cascada to-dos)
POST   /api/projects/:id/meetings/:mid/start                 # inicia: crea Task IN_PROGRESS por participante (409 si alguno tiene tarea en curso)
POST   /api/projects/:id/meetings/:mid/finish               # finaliza: completa las tareas de los participantes + congela durationMins + envía al dashboard los to-dos con responsable sin tarea
POST   /api/projects/:id/meetings/:mid/participants          # agrega participante (body { userId }) — solo antes de iniciar
DELETE /api/projects/:id/meetings/:mid/participants/:uid     # quita participante — solo antes de iniciar
POST   /api/projects/:id/meetings/:mid/todos                 # agrega tarea (title, ownerId?) — si la reunión ya terminó y nace con responsable, va directo al dashboard
PATCH  /api/projects/:id/meetings/:mid/todos/:tid            # edita tarea (title?, done?, ownerId?) — si la reunión ya terminó, cambiar el responsable crea/mueve/borra la tarea del dashboard
DELETE /api/projects/:id/meetings/:mid/todos/:tid            # elimina tarea

# Nube del proyecto (Archivos — repositorio tipo Drive sobre R2, projectFiles.controller.js)
GET    /api/projects/:id/files[?parentId=]              # un nivel: carpetas + archivos 'ready' + breadcrumb (cualquier miembro del workspace)
GET    /api/projects/:id/files/search?q=                # busca por nombre en todo el proyecto (máx. 50, cada uno con su path)
GET    /api/projects/:id/files/trash                    # papelera (solo las raíces de cada subárbol borrado)
POST   /api/projects/:id/files/folders                  # { name, parentId? }
POST   /api/projects/:id/files/presign                  # { name, mimeType, sizeBytes, parentId? } → URL de PUT directo a R2
POST   /api/projects/:id/files/direct                   # { name, content | contentBase64 | url, mimeType?, parentId? | folderPath? } — sube desde el servidor (agentes vía MCP), hasta 25MB por url; folderPath crea las carpetas que falten
POST   /api/projects/:id/files/:fileId/confirm          # valida tamaño real + magic bytes y marca 'ready'
DELETE /api/projects/:id/files/:fileId/pending          # aborta una subida pendiente
GET    /api/projects/:id/files/:fileId/download[?inline=1]  # proxy de los bytes desde R2
GET    /api/projects/:id/files/:fileId/content          # contenido como TEXTO (texto/md/CSV/JSON tal cual; PDF/DOCX extraídos) — 415 si no es legible, 413 si pesa más de 30MB, truncado a 200k caracteres
POST   /api/projects/:id/files/download-zip             # { itemIds } → ZIP en streaming
GET    /api/projects/:id/files/:fileId/locate           # archivo + breadcrumb de su carpeta (deep-link)
POST   /api/projects/:id/files/:itemId/public-link      # genera/rota el link público del ítem
DELETE /api/projects/:id/files/:itemId/public-link      # revoca el link público
POST   /api/projects/:id/files/:itemId/restore          # saca de la papelera (con su subárbol)
DELETE /api/projects/:id/files/:itemId/purge            # admin/owner: borra definitivamente (R2 + DB)
PATCH  /api/projects/:id/files/:itemId                  # renombra y/o mueve { name?, parentId? }
DELETE /api/projects/:id/files/:itemId                  # papelera (soft-delete, cascada al subárbol)
GET    /api/realtime
GET    /api/search                       # ?q= (mín. 2 caracteres) — buscador global: { tasks, pieces, events, files }, cada bloque filtrado por flag/acceso de su módulo. Un q que es sólo un número ("29943", "#29943", "tarea 29943") se resuelve como el id de la tarea y va primero (ahí no aplica el mínimo)
GET    /api/reports/by-project              # admin: proyecto→persona→tarea + horas registradas vs 100% horas contratadas
GET    /api/reports/by-user                 # admin: tareas planas por usuario (?userId=) — no usado por el front actual
GET    /api/reports/mine                    # registro propio: proyecto→tarea (rango libre)
GET    /api/reports/mine/productivity       # self-view de productividad del usuario (mes en curso, filtrado)

GET    /api/admin/productivity              # tabla por persona (?mode=current|closed)
GET    /api/admin/productivity/users/:userId/breakdown   # drill persona→proyecto→tarea del período (lazy)
GET    /api/admin/productivity/tasks                     # listado detallado (no agregado) de tareas — ?userId=&from=&to= (YYYY-MM-DD, default últimos 30 días)
POST   /api/admin/productivity/:userId/refresh           # regenera el análisis IA de una persona
POST   /api/admin/productivity/digest/send-now           # envía el digest de prueba al admin actual

GET    /api/users                        # workspace members (admin)
GET    /api/users/:id/tasks

GET    /api/admin/rrhh/logins
GET    /api/admin/rrhh/last-logins
GET    /api/admin/rrhh/user-summary/:id
PATCH  /api/admin/rrhh/vacation-days/:id
PATCH  /api/admin/rrhh/logins/:loginId          # editar hora/fecha de un ingreso (UserLogin)
DELETE /api/admin/rrhh/logins/:loginId          # eliminar un ingreso
GET    /api/admin/rrhh/metric-history           # ?metric=activeMembers|tenure|projectsPerPerson|avgLoginTime|punctuality&year=YYYY — historial mensual (12 meses)
PATCH  /api/admin/rrhh/legajo/:userId           # completar datos del legajo de otra persona (los `selfOnly` de salud se rechazan con 400 FIELD_SELF_ONLY)
POST   /api/admin/rrhh/legajo/:userId/request   # pedírselos: notificación LEGAJO_REQUESTED + email con link a /profile?legajo=
GET    /api/admin/rrhh/one-on-ones              # ?userId=&limit= — 1on1 del workspace (no dependen del flag eos)
POST   /api/admin/rrhh/one-on-ones              # { userId, date?, notes?, strikeId?, agreements? }
PATCH  /api/admin/rrhh/one-on-ones/:id          # `agreements` reemplaza la lista completa
DELETE /api/admin/rrhh/one-on-ones/:id
PATCH  /api/admin/rrhh/one-on-ones/:id/agreements/:agreementId   # tildar un acuerdo
GET    /api/admin/rrhh/attendance               # ?month=YYYY-MM — asistencia del mes por persona (presencia, licencias, ausencias, tardanzas, hora promedio de llegada, horas disponibles) + resumen. Reusa getAttendanceStats de Productividad; alimenta RRHH → Tiempo y asistencia

GET    /api/notifications                                # array con bucket ('action'|'info'), urgent, action, selfCloses…; ver plataforma.md
POST   /api/notifications/read-all
POST   /api/notifications/unread                         # { ids } — "Deshacer" del panel

# Avisos de la barra lateral — un solo request para todos los módulos.
# Una clave AUSENTE en `modules` = ese módulo no aplica para quien pregunta (ausente ≠ dot:false).
GET    /api/health                                # { ok: true } estático — healthcheck de Railway, no mira la base
GET    /api/health/ready                          # SELECT 1 con tope de 3 s → 200 { ok, db:'ok', latencyMs } | 503 { ok:false, db:'down' }. Para monitoreo externo (auditoría 9.2)
GET    /api/nav/counts                            # { modules: { ventas:{subs:{whatsapp:{n}}}, whatsapp_proyectos:{n}, rrhh:{dot}, contenido:{dot}, finanzas:{dot} }, at }

# Feedback — canal directo del usuario con el equipo que desarrolla BlissTracker
# (Preferencias → Personales). Solo alta: se lee en /api/superadmin/feedback, NO
# desde el workspace. El aviso sale a la casilla de plataforma con replyTo al autor.
POST   /api/feedback                              # body: { type: 'SUGGESTION'|'BUG', message }

# Push notifications (app mobile — CONGELADA, ver CLAUDE.md)
POST   /api/devices/register                      # body: { token, platform } — registra/refresca el Expo Push Token del dispositivo
DELETE /api/devices/register                      # body: { token } — deja de mandarle push (logout desde la app)

# Vacaciones y licencias — requiere feature flag 'rrhh'; rutas /admin/* requieren
# además acceso al módulo (moduleAccessGuard('rrhh'), admin/owner siempre pasa)
GET    /api/vacation/my                           # saldo + solicitudes propias (autoservicio, sin moduleAccessGuard)
POST   /api/vacation/my/request                  # crear solicitud (≥48h anticipación)
PATCH  /api/vacation/admin/adjust/:userId         # ajustar saldo de días
GET    /api/vacation/admin/adjustments/:userId    # historial de ajustes
GET    /api/vacation/admin/requests               # listar todas las solicitudes
PATCH  /api/vacation/admin/requests/:id          # aprobar o rechazar
PATCH  /api/vacation/admin/requests/:id/edit     # editar una solicitud ya existente (incluso revisada)

# Beneficios (horas libres / días home) — mismo criterio de flag/acceso que Vacaciones
GET    /api/benefits/my                           # saldos + solicitudes propias (autoservicio, sin moduleAccessGuard)
POST   /api/benefits/my/request                  # { bank, amount, date, reason? } crea solicitud pending
GET    /api/benefits/admin/balances               # ?bank=horas_libres|dias_home — lista miembros + saldo, desc
PATCH  /api/benefits/admin/balances/:userId       # { bank, newBalance, description } otorgar/ajustar a mano
GET    /api/benefits/admin/adjustments/:userId    # ?bank= historial de ajustes
GET    /api/benefits/admin/requests               # ?bank=&status= listar solicitudes
PATCH  /api/benefits/admin/requests/:id           # { status, reviewNote? } aprobar (resta el saldo) o rechazar

# EOS (requiere workspaceAdminOnly)
GET    /api/eos                                   # datos del workspace EOS
PATCH  /api/eos                                  # actualizar datos EOS
GET    /api/eos/personas
PATCH  /api/eos/people-analyzer                  # upsert rating GWC de un miembro
POST   /api/eos/strikes                        # { userId, reason, agreement? } — expiresAt sale de Workspace.strikeExpiryMonths
PATCH  /api/eos/strikes/:id                    # corregir el motivo / cargar el acuerdo
PATCH  /api/eos/strikes/:id/lift               # levantarla con motivo (no la borra; deja de contar)
DELETE /api/eos/strikes/:id                    # borrar de verdad: la cargada por error
POST   /api/eos/accountability                   # crear nodo del Accountability Chart
PATCH  /api/eos/accountability/:id
DELETE /api/eos/accountability/:id
GET    /api/eos/scorecard                        # métricas + entradas manuales + autoCatalog
GET    /api/eos/scorecard/notes/:period          # HTML de la nota del mes (YYYY-MM)
POST   /api/eos/scorecard/notes/:period          # { content } — AGREGA al final de la nota colaborativa del mes (Hocuspocus, doc vivo); firmado si es un agente
GET    /api/eos/scorecard/auto                    # ?year=YYYY — valores calculados de métricas automáticas por semana ISO { [autoKey]: { period: { value, top3 } } }
POST   /api/eos/scorecard                         # body: { ...manual } | { autoKey, goal? } para agregar un dato automático
PATCH  /api/eos/scorecard/:id                     # { ...campos, archived? } — archived true/false archiva o restaura sin borrar el historial
DELETE /api/eos/scorecard/:id
PUT    /api/eos/scorecard/:id/entries/:period    # upsert entrada semanal de métrica
GET    /api/eos/processes
POST   /api/eos/processes                       # { name, ownerRole?, description? }
PATCH  /api/eos/processes/:id
DELETE /api/eos/processes/:id
POST   /api/eos/processes/:id/steps
PATCH  /api/eos/processes/:id/steps/:stepId
DELETE /api/eos/processes/:id/steps/:stepId
GET    /api/eos/issues                           # ?type=weekly|quarterly
POST   /api/eos/issues                          # { title, description?, type?, priority?, ownerId? }
PATCH  /api/eos/issues/:id
DELETE /api/eos/issues/:id
GET    /api/eos/traction/rocks                   # ?quarter=YYYY-Q1
POST   /api/eos/traction/rocks                  # { title, quarter, ownerId?, description? }
PATCH  /api/eos/traction/rocks/:id
DELETE /api/eos/traction/rocks/:id
GET    /api/eos/traction/week                    # ?week=YYYY-Www — rocks + todos + meeting
POST   /api/eos/traction/todos
PATCH  /api/eos/traction/todos/:id
DELETE /api/eos/traction/todos/:id
POST   /api/eos/traction/todos/:id/send-to-dashboard   # crea + vincula una Task del dashboard al responsable (body { projectId? }; sin projectId usa EOSData.meetingProjectId); completarla tilda el To-Do
PUT    /api/eos/traction/meetings/:week          # upsert datos de la reunión L10 (date/type — sin rating; `notes` es derivado del doc colaborativo, no escribirlo por acá)
POST   /api/eos/traction/meetings/:week/notes    # { content } — AGREGA al final de las notas colaborativas de la reunión (Hocuspocus, doc vivo); firmado si es un agente
POST   /api/eos/traction/meetings/:week/participants        # agrega participante (body { userId }); crea la reunión si falta; solo antes de iniciar
POST   /api/eos/traction/meetings/:week/participants/from-project  # agrega a todo el equipo del proyecto de EOS configurado (idempotente)
DELETE /api/eos/traction/meetings/:week/participants/:uid   # quita participante (solo antes de iniciar)
POST   /api/eos/traction/meetings/:week/start    # inicia: crea Task IN_PROGRESS por participante en EOSData.meetingProjectId (409 si alguno tiene tarea en curso; 400 NO_MEETING_PROJECT sin proyecto)
POST   /api/eos/traction/meetings/:week/finish   # finaliza: completa esas tareas + congela durationMins
GET    /api/eos/assessment                       # ronda actual + mis respuestas + historial
POST   /api/eos/assessment/start                 # admin: abrir nueva ronda
POST   /api/eos/assessment/rounds/:id/response   # enviar respuestas (upsert)
POST   /api/eos/assessment/rounds/:id/close      # admin: cerrar ronda + generar análisis IA

# Chat interno — abierto a cualquier miembro activo del workspace (sin membership de canal),
# salvo canales con isPrivate=true (solo admin/owner, chequeado dentro de cada controller)
GET    /api/chat/channels                        # lista canales (materializa #general + canales de proyecto si faltan) con no-leídos/menciones; excluye privados para no-admins
POST   /api/chat/channels                         # admin: crea canal custom
PATCH  /api/chat/channels/:id                     # admin: edita canal custom (kind='custom' únicamente)
PATCH  /api/chat/channels/:id/privacy             # admin: togglea isPrivate — cualquier kind (general/project/custom)
DELETE /api/chat/channels/:id                     # admin: elimina canal custom (kind='custom' únicamente)
GET    /api/chat/channels/:id/messages            # ?before=<messageId>&limit=50 — paginado por cursor; 403 CHANNEL_PRIVATE si el canal es privado y no sos admin
GET    /api/chat/channels/:id/pinned              # lista mensajes fijados del canal (mismo gating de privacidad)
POST   /api/chat/channels/:id/messages            # envía mensaje (content y/o gifUrl), resuelve @menciones
POST   /api/chat/channels/:id/read                # marca el canal como leído + limpia menciones pendientes de ese canal
PATCH  /api/chat/messages/:messageId              # autor: edita su mensaje
DELETE /api/chat/messages/:messageId              # autor, o admin/owner (moderación): elimina el mensaje
PATCH  /api/chat/messages/:messageId/pin          # body { pinned }, cualquier miembro activo: fija/desfija el mensaje
POST   /api/chat/messages/:messageId/reactions    # body { emoji }, cualquier miembro activo: toggle de reacción por (mensaje, usuario, emoji)
GET    /api/chat/gifs/search                      # ?q= — proxy a Giphy (503 GIFS_NOT_CONFIGURED sin GIPHY_API_KEY)
GET    /api/chat/gifs/trending                    # proxy a Giphy trending

# Ventas (CRM) — requiere feature flag 'ventas' (front) + salesGuard (admin o equipo comercial)
GET    /api/ventas/dashboard                     # tarjetas + acciones hoy/vencidas
GET    /api/ventas/metrics                        # forecast ponderado + win rate + embudo + ranking + orígenes
GET    /api/ventas/team                           # responsables comerciales asignables (admins + roles con acceso al módulo)
GET    /api/ventas/lead-webhook                   # admin: estado del intake público de Leads (token + url, o null)
POST   /api/ventas/lead-webhook/regenerate        # admin: genera/regenera el token (invalida el anterior)
DELETE /api/ventas/lead-webhook                   # admin: desactiva (token = null)
GET    /api/ventas/origins                        # catálogo de orígenes: base + propios del workspace [{ key, label, custom, leadCount }]
POST   /api/ventas/origins                        # admin: { label } → crea un origen propio (key `c_<slug>`, fija); 409 si el nombre ya existe
PATCH  /api/ventas/origins/:key                   # admin: { label } → renombra (los leads no cambian); 404 para los del catálogo base
DELETE /api/ventas/origins/:key                   # admin: borra uno propio; 409 si lo usa algún lead
GET    /api/ventas/companies                      # ?search=
POST   /api/ventas/companies
GET    /api/ventas/companies/:id
PATCH  /api/ventas/companies/:id
DELETE /api/ventas/companies/:id                  # cascada: contactos + leads
GET    /api/ventas/contacts                       # ?companyId=
POST   /api/ventas/contacts
PATCH  /api/ventas/contacts/:id
DELETE /api/ventas/contacts/:id
GET    /api/ventas/leads                           # ?status=&ownerId=&origin=&from=&to=&search=&archived= (archived ausente = solo activos; 'true' = solo archivados)
POST   /api/ventas/leads                           # empresa/contacto inline opcional (newCompany/newContact)
GET    /api/ventas/leads/:id                       # detalle: empresa+contactos, timeline, propuestas, investigaciones
PATCH  /api/ventas/leads/:id                       # campos generales
DELETE /api/ventas/leads/:id
PATCH  /api/ventas/leads/:id/status                # { status, lostReason?, ownerId? } — loguea status_changed; 400 OWNER_REQUIRED al pasar a propuesta sin responsable con el seguimiento prendido
PATCH  /api/ventas/leads/:id/owner                 # { ownerId } — loguea owner_changed + notifica LEAD_ASSIGNED
PATCH  /api/ventas/leads/:id/followup              # { replied } — true corta el seguimiento de la propuesta, false lo retoma desde hoy
POST   /api/ventas/leads/:id/followup/extend       # 15 días más antes del cierre automático; 409 si no hay uno pendiente
GET    /api/ventas/proposal-followup               # { enabled, days, closeDay, hasTasksProject }
PUT    /api/ventas/proposal-followup               # { enabled, days, closeDay? } (closeDay null = no cerrar solos) — admin; devuelve además { started, withoutOwner }
PATCH  /api/ventas/leads/:id/archive               # { archived, reason?, markLost? } — archiva/desarchiva (fuera del Pipeline/lista principal, sin borrar; sin restricción de estado); reason opcional, solo al archivar (obligatorio con markLost, que además lo pasa a Perdido)
POST   /api/ventas/leads/:id/actions               # { title, dueAt?, ownerId? } — agrega próxima acción (ownerId default: quien la crea)
PATCH  /api/ventas/leads/:id/actions/:actionId/resolve  # marca resuelta (queda en el historial) + completa su tarea vinculada si tiene
DELETE /api/ventas/leads/:id/actions/:actionId
POST   /api/ventas/leads/:id/notes                 # { content } — nota manual del timeline
DELETE /api/ventas/leads/:id/notes/:noteId         # autor o admin
POST   /api/ventas/leads/:id/convert               # { name?, serviceIds?, memberIds? } — crea Proyecto (projects.service) + vincula
POST   /api/ventas/leads/:id/research              # dispara investigación IA async de la empresa → { researchId }
GET    /api/ventas/leads/:id/research              # investigación más reciente (para polling)
POST   /api/ventas/leads/:id/research/:researchId/report   # { instructions? } — genera/regenera el informe de diagnóstico para el cliente (IA, Sonnet)
PATCH  /api/ventas/leads/:id/research/:researchId/report   # { title?, html? } — edición manual del informe ya generado
GET    /api/ventas/leads/:id/proposals             # lista de propuestas (versiones)
POST   /api/ventas/leads/:id/proposals             # { plans: [{ label?, price?, currency?, serviceIds?, serviceNames? }], objectives? } — genera propuesta con IA (HTML)
PATCH  /api/ventas/leads/:id/proposals/:pid        # { content?, title?, status? } — editar/confirmar
DELETE /api/ventas/leads/:id/proposals/:pid
POST   /api/ventas/leads/:id/proposals/pdf         # multipart: file, title?, plans? (JSON) — propuesta nueva hecha por fuera, sin IA; nace confirmada
PUT    /api/ventas/leads/:id/proposals/:pid/pdf    # multipart: file, title?, plans? (JSON) — carga/reemplaza el PDF final y confirma
GET    /api/ventas/leads/:id/proposals/:pid/pdf    # ?inline=1 — { url, expiresIn } firmada
DELETE /api/ventas/leads/:id/proposals/:pid/pdf    # quita el PDF y vuelve la original (409 si la propuesta es solo el PDF)

# WhatsApp — motor de reglas de reactivación automática (admin-only, ver concepto homónimo)
POST   /api/whatsapp/conversations/:id/messages/:messageId/reaction  # { emoji } reacciona a un mensaje ('' = saca la nuestra); 24 hs y ≤30 días (ver "Reacciones" en whatsapp.md)
# Bot de WhatsApp — entrenamiento (ver concepto "WhatsApp Bot — entrenamiento")
POST   /api/whatsapp/bot/test                       # playground: corre generateBotReply con la config del formulario, sin persistir/mandar nada real
GET    /api/whatsapp/bot/documents                  # lista la base de conocimiento (metadata, sin extractedText/fileData)
POST   /api/whatsapp/bot/documents                  # sube PDF/DOCX/TXT (multipart, campo "file"), extrae el texto una sola vez
POST   /api/whatsapp/bot/documents/direct           # lo mismo en JSON para agentes: { name, content | contentBase64 | url } (lib/directUpload.js)
DELETE /api/whatsapp/bot/documents/:id
GET    /api/whatsapp/bot/escalations                # panel de calidad: últimos casos donde el bot pasó a un humano

GET    /api/whatsapp/automation-rules              # lista reglas + catálogo (triggerTypes, mergeTokens)
POST   /api/whatsapp/automation-rules              # crea regla
PATCH  /api/whatsapp/automation-rules/:id          # edita regla (o solo { active } para pausar/activar)
DELETE /api/whatsapp/automation-rules/:id
POST   /api/whatsapp/automation-rules/:id/run-now  # corre la regla ya mismo (mismo código que el cron 08:05 ART)

# WhatsApp por proyecto (flag + acceso `whatsapp_proyectos` + Project.whatsappEnabled; ver whatsapp.md)
GET    /api/whatsapp-proyectos/conversations                  # bandeja de todos los proyectos (solo listar; cada fila con su project)
GET    /api/whatsapp-proyectos/projects/:id/access            # { canConfigure } (equipo del proyecto o admin)
*      /api/whatsapp-proyectos/projects/:id/...               # las mismas rutas que /api/whatsapp (routes/whatsappScoped.js) menos contacto, atribución, click-to-chat y automation-rules; configurar el bot, plantillas y el número requieren canWrite
# WhatsApp — atribución del origen (ver "Atribución del origen de cada conversación" en whatsapp.md)
PATCH  /api/whatsapp/account/click-to-chat         # admin: { phone?, message? } del link de seguimiento; GET /api/whatsapp/account devuelve `clickToChat` (url, snippetUrl, clics/conversaciones de 30 días)
PATCH  /api/whatsapp/conversations/:id/attribution # { origin } — corrige el origen a mano (key de LEAD_ORIGINS o null); queda attributionManual

# Contenido (requiere feature flag 'contenido'). Lectura abierta a cualquier
# miembro activo del workspace; las mutaciones validan canWrite() adentro del handler.
GET    /api/contenido/projects/:id/pieces                        # ?from=&to=&status=&network=&ownerId=&q=&noDate=&skip=&take= — sin `status` devuelve todo salvo 'archivado' (lo publicado SÍ entra)
GET    /api/contenido/projects/:id/pieces/months                 # { months[], counts{mes:n}, unscheduled, hasUnscheduled } — pestañas de mes
POST   /api/contenido/projects/:id/pieces
GET    /api/contenido/projects/:id/pieces/:pid
PATCH  /api/contenido/projects/:id/pieces/:pid                   # campos parciales; status dispara ContentStatusEvent
DELETE /api/contenido/projects/:id/pieces/:pid
PATCH  /api/contenido/projects/:id/pieces/:pid/position           # { status, order } — drop del Kanban, reindexa la columna
GET    /api/contenido/projects/:id/pieces/:pid/history            # timeline append-only (ContentStatusEvent)
POST   /api/contenido/projects/:id/pieces/:pid/send-to-dashboard  # crea un tramo nuevo (Task) para el responsable ACTUAL; 409 si el tramo anterior sigue IN_PROGRESS
GET    /api/contenido/projects/:id/summary                        # { byStatus, total, awaitingClient } — badges
POST   /api/contenido/projects/:id/request-approval               # { pieceIds? } — email a los contactos que pueden aprobar
POST   /api/contenido/projects/:id/pieces/:pid/assets/presign     # { kind, mimeType, sizeBytes, fileName } → { assetId, uploadUrl }
POST   /api/contenido/projects/:id/pieces/:pid/assets/:aid/confirm  # valida tamaño real (HeadObject) + magic bytes (ranged GET)
POST   /api/contenido/projects/:id/pieces/:pid/assets/direct      # { name, url | contentBase64, mimeType? } — sube desde el servidor (agentes vía MCP), queda 'ready' en un paso. Mismos topes, cupo y cuota que presign/confirm; `content` (texto) no se acepta
POST   /api/contenido/projects/:id/pieces/:pid/assets              # multipart, fallback sin R2 (solo imagen)
PATCH  /api/contenido/projects/:id/pieces/:pid/assets/:aid         # reordenar
DELETE /api/contenido/projects/:id/pieces/:pid/assets/:aid
GET    /api/contenido/projects/:id/pieces/:pid/comments           # hilo completo (internal + client), el front separa por tab
POST   /api/contenido/projects/:id/pieces/:pid/comments           # { body, visibility? } — default 'internal'
DELETE /api/contenido/projects/:id/pieces/:pid/comments/:cid      # autor o admin/owner

# Calendario (requiere feature flag 'calendario'). GET /google/callback es el único
# sin auth (Google redirige el browser directo, no lleva Authorization header).
GET    /api/calendar/events                        # ?from=&to=[&projectId=] — eventos donde soy organizador/participante; con projectId, todas las reuniones de ese proyecto
POST   /api/calendar/events                         # { title, date, startTime, durationMins, projectId, participantIds[], meetLink?, notes?, recurrence? } — projectId obligatorio; con `recurrence: {frequency, weekdays?, endDate?}` crea una CalendarEventRecurrence (serie) en vez de un evento suelto, `date` es la primera ocurrencia
GET    /api/calendar/events/:id
PATCH  /api/calendar/events/:id                     # solo organizador; si cambia horario, resetea invitados a pending y re-notifica (projectId sigue sin poder ser null). `?scope=series` (solo ocurrencias de una serie) edita la plantilla + las ocurrencias futuras ya materializadas sin empezar — estilo Google Calendar "esta y las siguientes"; sin scope solo esta ocurrencia (y no se puede mover su `date` si es parte de una serie)
DELETE /api/calendar/events/:id                     # solo organizador, solo si realMeetingId es null. `?scope=series` cancela esta ocurrencia + las siguientes ya materializadas y termina la serie ahí; sin scope solo esta ocurrencia (deja una CalendarEventException para que la serie no la regenere)
POST   /api/calendar/events/:id/respond             # { status: 'accepted'|'declined' } — el participante. Aceptar una ocurrencia de una serie recurrente acepta automáticamente toda la serie (sin scope). Rechazar acepta `?scope=series` (esta y las siguientes) igual que editar/borrar
POST   /api/calendar/events/:id/start-meeting       # crea/arranca la ProjectMeeting real con los invitados que aceptaron
GET    /api/calendar/availability                   # ?userIds=&from=&to= — bloques ocupados/tentativos por persona. En la columna propia suma `salesActions`, `financeTasks` y `contentPieces` (día completo)
GET    /api/calendar/sales-actions                  # ?from=&to= — las mismas acciones, para la agenda de hoy del Dashboard
GET    /api/calendar/finance-tasks                  # ?from=&to= — tareas de Pendientes de Finanzas del usuario (abiertas por `date`, pospuestas por `postponedUntil`)
GET    /api/calendar/content-pieces                 # ?from=&to= — piezas de Contenido del usuario (scheduledDate, responsable interno, no publicadas ni archivadas; si hay tarea abierta en el dashboard, no se repiten)
POST   /api/calendar/availability/common-free-slots # { userIds, date, durationMins } — huecos libres en común
GET    /api/calendar/google/auth-url                # inicia la conexión OAuth personal con Google Calendar
GET    /api/calendar/google/callback                # callback OAuth (sin auth)
GET    /api/calendar/google/status                  # { connected, accountEmail }
GET    /api/calendar/google/usage                   # { stillConnectedIn, unknownAccount } — dónde más sigue conectada esa cuenta de Google (para el confirm)
DELETE /api/calendar/google                         # desconecta: borra la copia de eventos, desvincula reuniones empujadas, revoca en Google solo si es el último uso de la cuenta → { ok, revoked, stillConnectedIn }
GET    /api/calendar/external-calendars             # mis calendarios traídos de afuera (la URL iCal nunca vuelve, solo su host)
POST   /api/calendar/external-calendars             # { url, name?, color?, showDetails? } — suscribe una URL iCal (se prueba antes de guardar)
PATCH  /api/calendar/external-calendars/:id         # { name?, color?, active?, showDetails? }
DELETE /api/calendar/external-calendars/:id         # quita la suscripción (el de Google no desconecta la cuenta)
POST   /api/calendar/external-calendars/:id/sync    # fuerza el refresco de ese calendario
GET    /api/calendar/external-events                # ?from=&to=[&userIds=] — eventos ya traídos (cache); el título ajeno sale "Ocupado" salvo showDetails
GET    /api/calendar/external-events/:id            # detalle de uno (lo que abre el bloque de la grilla); la descripción y el link de entrar solo para su dueño

GET    /api/insights
POST   /api/insights/refresh
POST   /api/insights/feedback

GET    /api/role-expectations/mine
GET    /api/role-expectations
GET    /api/role-expectations/:roleName
PUT    /api/role-expectations/:roleName

# Marketing (requiere feature flag 'marketing')
POST   /api/marketing/geo/audit                  # dispara audit async, devuelve { auditId }
GET    /api/marketing/geo/audits                 # lista audits del workspace (?projectId=)
GET    /api/marketing/geo/audits/:id             # detalle completo de un audit
DELETE /api/marketing/geo/audits/:id             # elimina audit
GET    /api/marketing/geo/audits/:id/llms-txt    # genera contenido llms.txt con Claude
POST   /api/marketing/geo/audits/:id/schema      # genera JSON-LD Schema.org sugerido
POST   /api/marketing/projects/:id/geo/competitor-audits            # GEO de un competidor — { competitorId } (de Visibilidad IA, con dominio) o { url, name? }; async → { auditId }. El proyecto necesita websiteUrl; la URL propia → 400; una en curso por proyecto → 409; sin presupuesto → 429
GET    /api/marketing/projects/:id/geo/competitor-audits            # las últimas 20 del proyecto
GET    /api/marketing/projects/:id/geo/competitor-audits/:auditId   # detalle (polling) + comparison { scores, signals: { rows, schemaTypes, summary }, pagesCrawled }
DELETE /api/marketing/projects/:id/geo/competitor-audits/:auditId

# Marketing — OAuth callbacks (sin auth — vienen de Google/Meta/TikTok)
GET    /api/marketing/integrations/google/callback          # callback Google OAuth
GET    /api/marketing/integrations/meta/callback            # callback Instagram Business Login
GET    /api/marketing/integrations/meta-ads/callback        # callback Meta Ads (Facebook Login)
GET    /api/marketing/integrations/tiktok/callback          # callback TikTok OAuth (PKCE)

# Marketing — Integraciones (requieren auth)
GET    /api/marketing/integrations/google/auth-url          # ?projectId=&type=google_analytics
GET    /api/marketing/integrations/meta/auth-url            # ?projectId=
GET    /api/marketing/integrations/meta-ads/auth-url        # ?projectId=
GET    /api/marketing/integrations/tiktok/auth-url          # ?projectId=
POST   /api/marketing/projects/:id/integrations/connect-existing      # reutiliza tokens vigentes del workspace (mismo type)
POST   /api/marketing/projects/:id/integrations/instagram/connect-token  # conectar Instagram con token manual
POST   /api/marketing/projects/:id/integrations/meta-ads/connect-token   # conectar Meta Ads con System User Token
GET    /api/marketing/projects/:id/integrations/meta-ads/accounts        # cuentas publicitarias que ve el token conectado, con `selected` (las del proyecto) y `available`
PUT    /api/marketing/projects/:id/integrations/meta-ads/accounts        # { accountIds } — reemplaza las cuentas del proyecto (hasta 10, misma moneda, la primera es la principal)
POST   /api/marketing/projects/:id/integrations/chatgpt-ads/connect-token # conectar ChatGPT Ads con la API key de Ads Manager (sin OAuth: la key está scopeada a una cuenta)
GET    /api/marketing/projects/:id/integrations             # lista integraciones del proyecto
GET    /api/marketing/connections                           # ?projectId= y ?state=all|pending|expired|missing. Estado de TODAS las fuentes (active|expired|missing) + reconnectUrl a la pantalla de la app donde se conecta. Default: `all` con projectId, `pending` sin él. `expiresAt` solo si es futuro (el token con refresh se renueva solo). Resuelve el gate de privados adentro (no cuelga de /projects/:id)
PATCH  /api/marketing/projects/:id/integrations/:type       # actualizar propertyId / customerId
GET    /api/marketing/projects/:id/integrations/:type/disconnect-preview  # { stillConnectedIn, unknownAccount, youtubePurgeAfter } — para el confirm, no toca nada
DELETE /api/marketing/projects/:id/integrations/:type       # desconectar; revoca en Google solo si es el último uso de la cuenta; YouTube programa el borrado de sus datos → { ok, revoked, stillConnectedIn, youtubePurgeAfter }

# Marketing — Analytics GA4
GET    /api/marketing/projects/:id/analytics                # ?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
GET    /api/marketing/projects/:id/analytics/monthly        # ?months=12 — serie mes a mes (visitas + eventos clave), 1 sola query a GA4
POST   /api/marketing/projects/:id/analytics/ask            # body: { question } — pregunta libre a GA4 vía IA; devuelve { answer, steps }
GET    /api/marketing/projects/:id/ads                      # datos de ads agregados (Meta + Google)
GET    /api/marketing/projects/:id/ai-traffic               # tráfico desde fuentes AI (Perplexity, ChatGPT, etc.)
GET    /api/marketing/projects/:id/health-score             # score compuesto: GEO + keywords + GA4 + PageSpeed

# Marketing — Google Ads
GET    /api/marketing/projects/:id/google-ads               # ?datePreset= — requiere customerId en integration + GOOGLE_ADS_DEVELOPER_TOKEN

# Marketing — Meta Ads
GET    /api/marketing/projects/:id/meta-ads                 # ?datePreset=&accountId= — usa token de ProjectIntegration type=meta_ads; con varias cuentas las suma (accountId filtra a una)

# Marketing — ChatGPT Ads (OpenAI Advertiser API)
GET    /api/marketing/projects/:id/chatgpt-ads              # ?datePreset= — usa la API key de ProjectIntegration type=chatgpt_ads

# Marketing — Instagram
POST   /api/marketing/projects/:id/integrations/instagram/connect-scrape  # conectar por scraping, body: { url | username }
GET    /api/marketing/projects/:id/instagram                # métricas del mes actual (modo scrape: snapshot cacheado)
GET    /api/marketing/projects/:id/instagram/snapshots      # ?months=12
POST   /api/marketing/projects/:id/instagram/snapshots      # body: { month }
GET    /api/marketing/projects/:id/instagram/followers      # ?from=YYYY-MM-DD&to=YYYY-MM-DD
POST   /api/marketing/projects/:id/instagram/scrape/refresh # fuerza scrape fresco (cooldown 30min) — solo integración scrape

# Marketing — Competidores (RRSS, scraping)
GET    /api/marketing/projects/:id/competitors              # ?platform=instagram — lista + ganancia de seguidores del mes
POST   /api/marketing/projects/:id/competitors              # body: { url | username, platform? } — agrega + primer scrape
GET    /api/marketing/projects/:id/competitors/:cid/history # ?months=6 — snapshots + follower logs
POST   /api/marketing/projects/:id/competitors/:cid/refresh # re-scrapea (cooldown 30min)
DELETE /api/marketing/projects/:id/competitors/:cid         # elimina competidor

# Marketing — TikTok
GET    /api/marketing/projects/:id/tiktok                   # métricas del mes actual
GET    /api/marketing/projects/:id/tiktok/snapshots         # ?months=12
POST   /api/marketing/projects/:id/tiktok/snapshots         # body: { month }
GET    /api/marketing/projects/:id/tiktok/followers         # ?from=YYYY-MM-DD&to=YYYY-MM-DD

# Marketing — YouTube (usa el OAuth de Google con type=google_youtube)
GET    /api/marketing/projects/:id/youtube                  # métricas del mes actual (suscriptores, vistas, videos nuevos largos/shorts)
GET    /api/marketing/projects/:id/youtube/snapshots        # ?months=12
POST   /api/marketing/projects/:id/youtube/snapshots        # body: { month }
DELETE /api/marketing/projects/:id/youtube/snapshots/:month
GET    /api/marketing/projects/:id/youtube/followers        # ?from=YYYY-MM-DD&to=YYYY-MM-DD (suscriptores por día)
GET    /api/marketing/projects/:id/youtube/data-purge       # { purge: { purgeAfter, reason, accountEmail } | null } — fecha de borrado de sus datos de YouTube

# Marketing — LinkedIn (Company Page)
GET    /api/marketing/integrations/linkedin/auth-url        # ?projectId=
GET    /api/marketing/integrations/linkedin/callback        # callback OAuth (sin auth)
POST   /api/marketing/projects/:id/integrations/linkedin/connect-scrape  # conectar por scraping, body: { url | company }
GET    /api/marketing/projects/:id/linkedin                 # métricas del mes actual (modo scrape: snapshot cacheado)
GET    /api/marketing/projects/:id/linkedin/orgs            # lista pages donde el user es admin (selector post-OAuth)
GET    /api/marketing/projects/:id/linkedin/snapshots       # ?months=12
POST   /api/marketing/projects/:id/linkedin/snapshots       # body: { month }
GET    /api/marketing/projects/:id/linkedin/followers       # ?from=YYYY-MM-DD&to=YYYY-MM-DD
POST   /api/marketing/projects/:id/linkedin/scrape/refresh  # fuerza scrape fresco (cooldown 30min) — solo integración scrape
GET    /api/marketing/projects/:id/linkedin/scrape-debug    # ?company=<url|slug> — diagnóstico: output crudo de Apify + normalizado (botón "🔍 Diagnóstico")

# Marketing — Facebook (Página)
GET    /api/marketing/integrations/facebook/auth-url        # ?projectId= (Facebook Login oficial)
GET    /api/marketing/integrations/facebook/callback        # callback OAuth (sin auth)
POST   /api/marketing/projects/:id/integrations/facebook/connect-token   # System User Token, body: { accessToken, pageId? }
POST   /api/marketing/projects/:id/integrations/facebook/connect-scrape  # conectar por scraping, body: { url | page }
GET    /api/marketing/projects/:id/facebook                 # métricas del mes actual (modo scrape: snapshot cacheado)
GET    /api/marketing/projects/:id/facebook/snapshots       # ?months=12
POST   /api/marketing/projects/:id/facebook/snapshots       # body: { month }
GET    /api/marketing/projects/:id/facebook/followers       # ?from=YYYY-MM-DD&to=YYYY-MM-DD
POST   /api/marketing/projects/:id/facebook/scrape/refresh  # fuerza scrape fresco (cooldown 30min) — solo integración scrape
GET    /api/marketing/projects/:id/facebook/scrape-debug    # ?page=<url|slug> — diagnóstico: output crudo de Apify + normalizado

# Marketing — Snapshots GA4 e Insights IA
GET    /api/marketing/projects/:id/snapshots                # ?month=YYYY-MM
POST   /api/marketing/projects/:id/snapshots                # body: { month } — guarda snapshot GA4 del mes
GET    /api/marketing/projects/:id/insights/:month          # análisis IA del mes (YYYY-MM)
POST   /api/marketing/projects/:id/insights/:month          # genera análisis IA con Claude Haiku (mes en curso: refresca el snapshot y compara contra los mismos días del mes anterior)

# Marketing — PageSpeed Insights
POST   /api/marketing/projects/:id/pagespeed                # body: { strategy, url? } — dispara análisis async, devuelve { resultId }. `url` solo puede ser una del propio sitio (home o prioritaria)
GET    /api/marketing/projects/:id/pagespeed                # ?strategy=mobile&limit=5&url= — historial de resultados
GET    /api/marketing/projects/:id/pagespeed/urls           # páginas medibles: el home + las prioritarias del brief seo_sem
GET    /api/marketing/projects/:id/pagespeed/:resultId      # estado y detalle de un análisis

# Marketing — Search Console (SEO)
GET    /api/marketing/projects/:id/search-console           # ?startDate=&endDate=&compare=true — datos live GSC
GET    /api/marketing/projects/:id/search-console/query-pages  # top queries + páginas
GET    /api/marketing/projects/:id/search-console/sites       # propiedades que la cuenta conectada puede leer (id exacto, ej. sc-domain:x) + accountEmail
GET    /api/marketing/projects/:id/seo/snapshot/:month      # obtener SEOSnapshot guardado (YYYY-MM)
POST   /api/marketing/projects/:id/seo/snapshots            # body: { month } — guardar snapshot GSC manualmente
GET    /api/marketing/projects/:id/seo/ai-insights          # análisis IA SEO del mes
POST   /api/marketing/projects/:id/seo/ai-insights          # generar análisis IA SEO
GET    /api/marketing/projects/:id/domain-rating            # Domain Rating (Ahrefs) cacheado + historial (últimas 6 lecturas)
POST   /api/marketing/projects/:id/domain-rating/refresh    # refresca el Domain Rating desde Ahrefs (endpoint free)

# Marketing — Enlaces (backlinks). Escritura: admin/owner o equipo del proyecto (canWrite).
# OJO: las rutas estáticas van ANTES de /:blId en marketing.routes.js, o `profile` cae en el handler de un id.
POST   /api/marketing/projects/:id/backlinks/import                # body: { csv, format: auto|ahrefs|semrush|gsc, target: own|prospects, competitorDomain?, dryRun } — el CSV va como TEXTO en el JSON (no multipart); con dryRun no escribe nada. Con target=prospects las filas se AGRUPAN POR DOMINIO y la respuesta trae { domains, createdCount, mergedCount }
POST   /api/marketing/projects/:id/backlinks/verify                # dispara el verificador (async) → 201 { jobId }. 429 COOLDOWN (6h, con waitMinutes) · 409 ALREADY_RUNNING · 400 NO_LINKS/NO_SITE_URL
GET    /api/marketing/projects/:id/backlinks/jobs                  # últimos 10 jobs (verify y classify)
GET    /api/marketing/projects/:id/backlinks/jobs/:jobId           # polling: { status, errorMsg (progreso en vivo), checked, changed, lost }
GET    /api/marketing/projects/:id/backlinks                      # inventario (?status=&domain=&source=&q=&page=&limit=) → { items, total, counts, lastJob }
POST   /api/marketing/projects/:id/backlinks                      # alta. Objeto → 201 la fila (409 ALREADY_EXISTS si ya estaba); array → { created, skipped } (un duplicado no frena el lote)
PATCH  /api/marketing/projects/:id/backlinks/:blId                # editar. `status` lo sella como confirmado a mano (statusLockedAt); `unlockStatus:true` lo libera
DELETE /api/marketing/projects/:id/backlinks/:blId                # borra el enlace y, en cascada, su historial de chequeos
GET    /api/marketing/projects/:id/backlinks/:blId/checks         # historial de verificación, append-only (?limit=20)
GET    /api/marketing/projects/:id/backlinks/profile              # { live, totalLinks, readings, snapshots, domainRating, drHistory, hasUrl }
POST   /api/marketing/projects/:id/backlinks/profile/readings     # body: { reportedDomains?, reportedLinks?, reportedSource?, notes? } — los conteos propios los calcula el backend

# Marketing — Mailing (flag 'mailing' además de los gates de Marketing). Escritura: canWrite. Ver docs/claude/mailing.md
GET    /api/marketing/projects/:id/mailing/config                   # forma pública: sin credentials ni webhookSecret (configured + credentialsHint + webhookUrl)
PUT    /api/marketing/projects/:id/mailing/config                   # { provider, credentials?, fromName, fromEmail, replyTo, postalAddress, brandColor, dailyLimit, sendWindowStart, sendWindowEnd } — clave ausente = no se toca; credentials ausente = conservar; cambiar proveedor/credencial/remitente → unverified
POST   /api/marketing/projects/:id/mailing/config/verify            # verifica con el proveedor (Resend: dominio verificado + crea el webhook + guarda los límites del plan) → { config, warnings, info }; 400 deja status=invalid con lastError
GET    /api/marketing/projects/:id/mailing/config/usage             # plan y consumo EN VIVO de la cuenta del proveedor (solo Resend: { supported, ok, usage: { plan: free|paid, daily, monthly } } | { ok:false, restricted }); otros → { supported: false }
PUT    /api/marketing/projects/:id/mailing/config/webhook-secret    # { secret: 'whsec_…' } — webhook de Resend creado a mano (key de solo envío)
GET    /api/marketing/projects/:id/mailing/lists                    # { lists: [{…, total, subscribed}], contactCounts por estado }
POST   /api/marketing/projects/:id/mailing/lists                    # { name, description? } — nombre único por proyecto (409)
PATCH  /api/marketing/projects/:id/mailing/lists/:listId            # { name?, description?, doubleOptIn?, formSuccessUrl? (https) }
DELETE /api/marketing/projects/:id/mailing/lists/:listId            # los contactos quedan, solo se van las pertenencias
GET    /api/marketing/projects/:id/mailing/contacts                 # ?listId=&status=&q=&page=&pageSize= → { items (con listIds), total }
POST   /api/marketing/projects/:id/mailing/contacts                 # { email, firstName?, lastName?, fields?, listIds? } — si existe se suma a las bases sin cambiar su estado
PATCH  /api/marketing/projects/:id/mailing/contacts/:contactId      # status a mano: → unsubscribed siempre; → subscribed solo desde bounced
DELETE /api/marketing/projects/:id/mailing/contacts/:contactId
POST   /api/marketing/projects/:id/mailing/contacts/bulk            # { action: add-to-list|remove-from-list|unsubscribe|delete, contactIds, listId? }
POST   /api/marketing/projects/:id/mailing/contacts/batch           # { contacts: [{email, firstName, lastName, fields}] ≤50, listIds } — alta directa (suscriptos), mismas reglas que import; source/consentSource 'agent' si viene por MCP
POST   /api/marketing/projects/:id/mailing/contacts/unsubscribe     # { email | contactId, reason? } → { contact, changed } — rebotados/quejas quedan como están
POST   /api/marketing/projects/:id/mailing/contacts/import          # { rows: [{email, firstName, lastName, fields}] ≤2000, listIds, consent: true, dryRun } — nunca re-suscribe
POST   /api/marketing/projects/:id/mailing/lists/:listId/form       # { enabled } — genera/borra el token del formulario público (reactivar = token NUEVO) → base con subscribeUrl
POST   /api/marketing/projects/:id/mailing/lists/:listId/crm-sync   # { dryRun, consent } — repite la importación de Ventas con el filtro guardado (crmFilter)
GET    /api/marketing/projects/:id/mailing/crm/options              # { available (flag ventas + acceso), statuses, origins }
POST   /api/marketing/projects/:id/mailing/crm/import               # { listId, filter: { statuses, origins, onlyPrimary, includeArchived }, dryRun, consent } — 403 sin acceso a Ventas; tope 20.000 (truncated)
POST   /api/marketing/projects/:id/mailing/images/direct            # JSON { name?, contentBase64 | url } → { url } (para agentes; misma validación que el multipart)
POST   /api/marketing/projects/:id/mailing/images                   # multipart `file` (PNG/JPG/GIF/WEBP ≤5MB) → R2 con URL pública permanente → { url }; 503 sin R2
POST   /api/marketing/projects/:id/mailing/audience                 # { includeListIds, excludeListIds } o { resendOfId } → { count, capacity: { dailyLimit, usedToday, queuedAhead, days, finishDate } }
GET    /api/marketing/projects/:id/mailing/campaigns                # lista con contadores
POST   /api/marketing/projects/:id/mailing/campaigns                # { name } → borrador con bloques de arranque
GET    /api/marketing/projects/:id/mailing/campaigns/:campaignId    # sin el snapshot html/text
PATCH  /api/marketing/projects/:id/mailing/campaigns/:campaignId    # solo draft/scheduled (409 si ya se lanzó). Acepta subjectB (null lo apaga), abTestPercent (10/20/30/50/100), abWaitHours (1-72)
DELETE /api/marketing/projects/:id/mailing/campaigns/:campaignId    # 409 si está sending/paused (cancelar primero)
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/duplicate
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/resend-non-openers  # solo sobre una campaña `sent` → 201 borrador con resendOfId (+ `audience`); 409 si no terminó
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/preview   # { subject?, preheader?, blocks? } → { html } (mismo render que el envío)
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/test      # { emails ≤5 } — sin tracking, no consume tope ni métricas
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/launch    # { scheduledAt? } — futura → scheduled; si no, congela y encola (400 con problems si falta algo)
POST   /api/marketing/projects/:id/mailing/campaigns/:campaignId/pause|resume|cancel|unschedule  # todas vía MCP también; launch de un agente avisa al equipo (MAILING_LAUNCHED)
GET    /api/marketing/projects/:id/mailing/campaigns/:campaignId/stats      # { campaign, progress por estado, pending, capacity, links, hourly (aperturas por hora, 72h) }
GET    /api/marketing/projects/:id/mailing/campaigns/:campaignId/recipients # ?filter=opened|clicked|unsubscribed|<status>&q=&page=
GET    /api/marketing/summary/mailing                               # sin proyecto: últimas 30 campañas del workspace (respeta privacidad y Marketing apagado)
# Mailing — públicos (sin auth; el token aleatorio de MailingSend identifica el envío). o/ y c/ exentos del globalLimiter
GET    /api/public/mailing/o/:token(.gif)    # pixel de apertura, siempre 200
GET    /api/public/mailing/c/:token/:idx     # 302 a MailingLink.url (de la DB, no del request); 404 si no existe
GET    /api/public/mailing/u/:token          # datos para la página /baja/:token (email enmascarado, remitente)
POST   /api/public/mailing/u/:token          # baja — la página (JSON { reason }) y el one-click RFC 8058 de Gmail/Yahoo (form-urlencoded)
POST   /api/mailing/webhook/resend/:token    # webhook de Resend del cliente (raw body, firma Svix con el secreto del proyecto)
POST   /api/mailing/webhook/ses/:token       # SNS de Amazon SES (raw text/plain, firma SNS; SubscriptionConfirmation se confirma sola y fija el tópico)
POST   /api/public/mailing/subscribe/:formToken  # formulario público (form-urlencoded → 303, JSON → { ok, status }); CORS abierto solo acá; 20/h por form+IP
GET    /api/public/mailing/confirm/:token    # datos para /confirmar-suscripcion/:token
POST   /api/public/mailing/confirm/:token    # confirma el doble opt-in (410 si venció a los 7 días)

# Competencia y oportunidades — el MISMO recurso (BacklinkProspect), con la unidad en el DOMINIO.
# Una oportunidad es un prospecto `conseguible` que todavía no tenemos: su vista es este endpoint con otro filtro.
GET    /api/marketing/projects/:id/backlinks/prospects            # ?verdict=&pipeline=&alreadyLinked=&competitor=&q=&view=&page=&limit= → { items (con effectiveVerdict, competitors parseado, verdictLocked), total, counts, pipelineCounts }. `verdict=ya_lo_tenemos` filtra por el booleano, no por la columna. **`view=pipeline`** (la vista Oportunidades) trae lo conseguible MÁS lo que ya se está trabajando, sin filtrar por `alreadyLinked`
POST   /api/marketing/projects/:id/backlinks/prospects            # alta. Objeto → 201 la fila, o 200 si el dominio ya estaba y se le fusionó la evidencia; array → { created, merged, skipped }. `competitorDomain` va al lado del lote (body en el objeto, ?competitorDomain= en el array)
POST   /api/marketing/projects/:id/backlinks/prospects/classify   # clasificación IA en lote (async) → 201 { jobId, pending }. 409 ALREADY_RUNNING · 400 NO_PROSPECTS. `rerun:true` rehace la opinión de la IA, nunca la corregida a mano. CONSUME TOKENS del workspace: nunca entra al cron. Se poll-ea con el mismo GET .../backlinks/jobs/:jobId
POST   /api/marketing/projects/:id/backlinks/prospects/:pid/promote # cierra la oportunidad: crea el Backlink (source `prospect`) + pipelineStatus `conseguido` en una $transaction, y después corre el cruce → 201 { backlink, prospect }. 409 ALREADY_PROMOTED con el enlace que ya había. body { sourceUrl?, anchor?, linkType?, placement? }: SIN `sourceUrl` el enlace nace `verifiable: false` (el exampleUrl del prospecto enlaza al COMPETIDOR, no a nosotros)
PATCH  /api/marketing/projects/:id/backlinks/prospects/:pid       # `verdict` sella verdictLockedAt (la IA deja de pisarlo); `resetVerdict:true` lo libera. El `domain` NO se puede cambiar (400): es la identidad de la fila
DELETE /api/marketing/projects/:id/backlinks/prospects/:pid

# Marketing — Keyword Tracking
GET    /api/marketing/projects/:id/keywords                       # lista keywords trackeadas (?country=)
POST   /api/marketing/projects/:id/keywords                       # body: { query } — agregar keyword
DELETE /api/marketing/projects/:id/keywords/:kwId                 # eliminar keyword
GET    /api/marketing/projects/:id/keywords/suggest               # sugerencias GSC (?country=)
GET    /api/marketing/projects/:id/keywords/heatmap               # heatmap de posiciones (últimos 6 meses)
GET    /api/marketing/projects/:id/keywords/history-batch         # ?months=6 — historial de múltiples keywords
GET    /api/marketing/projects/:id/keywords/serp-batch            # snapshots SERP recientes para todas las keywords
GET    /api/marketing/projects/:id/keywords/:kwId/history         # historial de una keyword
POST   /api/marketing/projects/:id/keywords/:kwId/analysis        # análisis IA de una keyword
GET    /api/marketing/projects/:id/keywords/:kwId/serp            # snapshot SERP más reciente (reutiliza si <24h)
POST   /api/marketing/projects/:id/keywords/:kwId/serp/refresh    # fuerza nueva captura SERP (cooldown 15min)

# Marketing — Cannibalization (canibalización SEO)
POST   /api/marketing/projects/:id/cannibal                 # dispara análisis async (body: dateRange?, language?)
GET    /api/marketing/projects/:id/cannibal                 # lista reportes
GET    /api/marketing/projects/:id/cannibal/brand-terms     # términos de marca + URL esperada; ?suggest=1 agrega sugerencias desde Search Console (no aplicadas)
PUT    /api/marketing/projects/:id/cannibal/brand-terms     # body: { terms, brandUrl? } — reemplaza la lista (canWrite)
GET    /api/marketing/projects/:id/cannibal/protected-urls  # lista URLs protegidas del proyecto (nunca 301/noindex)
PUT    /api/marketing/projects/:id/cannibal/protected-urls  # reemplaza la lista completa (canWrite: admin/owner o equipo del proyecto)
GET    /api/marketing/projects/:id/cannibal/resolutions     # conflictos marcados como resueltos (+ los reabiertos, con evidencia)
POST   /api/marketing/projects/:id/cannibal/resolutions     # marcar resuelto (body: query, language?, action?, note?, resolvedAt?, mainUrl?, urls?) — upsert por (query, idioma), canWrite
DELETE /api/marketing/projects/:id/cannibal/resolutions/:rid # desmarcar: vuelve a la lista de abiertos (canWrite)
GET    /api/marketing/projects/:id/cannibal/:rid            # detalle de un reporte (conflicts ABIERTOS + resolvedConflicts + hreflangIssues + indexedByMistake; conteos recalculados sobre los abiertos)
DELETE /api/marketing/projects/:id/cannibal/:rid            # eliminar reporte

# Marketing — SEO Fase 1-4 (Oportunidades, Content Brief, On-Page, Content Gap)
GET    /api/marketing/projects/:id/seo/opportunities        # striking distance + content decay + CTR bajo (en vivo, sin IA)
GET    /api/marketing/projects/:id/seo/action-plan          # agrega findings GEO/cannibal/pagespeed/oportunidades priorizados
GET    /api/marketing/projects/:id/content-briefs           # lista content briefs
POST   /api/marketing/projects/:id/content-briefs           # body: { keyword } — genera content brief IA + SERP
GET    /api/marketing/projects/:id/content-briefs/:briefId
DELETE /api/marketing/projects/:id/content-briefs/:briefId
POST   /api/marketing/projects/:id/onpage/audit             # dispara auditoría on-page async, devuelve { auditId }
GET    /api/marketing/projects/:id/onpage/audits            # historial
GET    /api/marketing/projects/:id/onpage/audits/:auditId   # estado + detalle (polling)
DELETE /api/marketing/projects/:id/onpage/audits/:auditId
POST   /api/marketing/projects/:id/content-gap              # body: { keyword } — dispara content gap async
GET    /api/marketing/projects/:id/content-gaps            # lista
GET    /api/marketing/projects/:id/content-gaps/:gapId      # detalle (polling)
DELETE /api/marketing/projects/:id/content-gaps/:gapId

# Inventario del blog (Contenido SEO → Inventario del blog; ver concepto "Inventario del blog"
# en docs/claude/marketing-geo-seo.md). Cada nota es una ContentPiece con `publishedUrl`. Piden lo de
# Marketing (flag + acceso + Project.marketingEnabled), no lo de Contenido. Escrituras: canWrite.
GET    /api/marketing/projects/:id/blog/inventory          # ?language=(es|en|pt|none)&status=&trend=(sube|baja|estable|nuevo)&alert=(1|dismissed)&q=&sort=(clicks|impressions|position|published|title)&dir= — las notas con su cruce de Search Console (28 días + variación contra los 28 anteriores), top 5 consultas, alertas y traducciones
POST   /api/marketing/projects/:id/blog/refresh            # { force? } — vuelve a pedirle los datos a Search Console (3 queries para todo el blog). Mínimo 10 min entre refrescos salvo force; 400 NO_SEARCH_CONSOLE / NO_SITE_URL
POST   /api/marketing/projects/:id/blog/import             # { source: 'wordpress'|'sitemap', url?, filter?, defaultLanguage?, dryRun? } — crea una pieza 'publicado' por entrada ya publicada del sitio. Idempotente (lo ya cargado se saltea); 400 WP_API_UNAVAILABLE / SITEMAP_UNAVAILABLE / NO_SITE_URL
GET    /api/marketing/projects/:id/blog/pieces             # ?q=&withoutUrl=1 — buscador de piezas por título (máx 10): "Agregar nota" (las que no tienen URL) y elegir la otra versión al vincular una traducción
GET    /api/marketing/projects/:id/blog/notes/:pid         # ficha SEO de una nota (misma forma que una fila del inventario)
PATCH  /api/marketing/projects/:id/blog/notes/:pid         # { publishedUrl?, language?, seoKeyword?, seoKeywords? } — sólo los datos SEO; URL http/https; 400 si no viene ninguno
POST   /api/marketing/projects/:id/blog/notes/:pid/translations  # { pieceId } — marca las dos piezas como la misma nota en otro idioma; FUSIONA los grupos si ya tenían
DELETE /api/marketing/projects/:id/blog/notes/:pid/translations  # saca la pieza de su grupo (y si queda una sola, lo disuelve) — devuelve { unlinked, note }
POST   /api/marketing/projects/:id/blog/notes/:pid/alerts/dismiss        # { code: losing_traffic|position_drop|low_ctr } — "No aplica": DismissedFinding source 'blog_inventory', firma `${pieceId}:${code}`; devuelve la nota
DELETE /api/marketing/projects/:id/blog/notes/:pid/alerts/:code/dismiss  # restaura la alerta descartada; devuelve la nota

# Marketing — Ads Snapshots
POST   /api/marketing/projects/:id/ads-snapshots            # body: { month, type: "meta_ads"|"google_ads"|"chatgpt_ads" } — guardar snapshot manual
GET    /api/marketing/projects/:id/ads-snapshots            # ?type=meta_ads|google_ads|chatgpt_ads&months=6 — historial

# Marketing — Refresco masivo (GA4, Search Console, Domain Rating, Keywords, RRSS, Ads, PageSpeed)
POST   /api/marketing/refresh                               # body: { projectId?, sources?: [...] } — async, devuelve { jobId }
GET    /api/marketing/refresh/:jobId                        # polling: { status, summary, results: [{projectId,projectName,source,status,detail?,waitMinutes?}] }

# Marketing — Vistas cross-proyecto (sin proyecto seleccionado)
GET    /api/marketing/summary/analytics                     # AnalyticsSnapshot más reciente por proyecto, ordenado por sesiones desc
GET    /api/marketing/summary/performance                   # PageSpeedResult más reciente por proyecto, ordenado por score desc
GET    /api/marketing/summary/instagram                     # InstagramSnapshot más reciente por proyecto, ordenado por seguidores desc
GET    /api/marketing/summary/tiktok                        # TikTokSnapshot más reciente por proyecto, ordenado por seguidores desc
GET    /api/marketing/summary/youtube                       # YouTubeSnapshot más reciente por proyecto, ordenado por suscriptores desc
GET    /api/marketing/summary/linkedin                      # LinkedinSnapshot más reciente por proyecto, ordenado por seguidores desc
GET    /api/marketing/summary/facebook                      # FacebookSnapshot más reciente por proyecto, ordenado por seguidores desc
GET    /api/marketing/summary/ads                           # AdsSnapshot más reciente por proyecto, ?type=meta_ads|google_ads|chatgpt_ads, ordenado por spend desc
GET    /api/marketing/summary/reports                       # todos los MonthlyReport del workspace, ?limit=20&offset=0
GET    /api/marketing/summary/seo                           # sitios web del workspace ordenados por Domain Rating (Ahrefs) desc

# Marketing — Informes mensuales (autenticados)
GET    /api/marketing/projects/:id/reports                          # lista informes del proyecto
GET    /api/marketing/projects/:id/report-sections                  # estado por sección (available + integration) para el modal "Generar informe"
GET    /api/marketing/projects/:id/reports/:month                   # obtiene/crea informe (YYYY-MM) — perezoso: agrega datos solo si ya fue generado
PATCH  /api/marketing/projects/:id/reports/:month                   # actualiza notes y analysis
POST   /api/marketing/projects/:id/reports/:month/regenerate        # genera/regenera con body { enabledSections, periodStart?, periodEnd? } (limpia analysis + dataCache)
PATCH  /api/marketing/projects/:id/reports/:month/status            # body { status: 'draft'|'published' } — publica/despublica (solo publicados son visibles por el link)
PATCH  /api/marketing/projects/:id/reports/:month/sections          # body { remove: [keys] } — elimina secciones/grupos del informe generado (sin regenerar): actualiza enabledSections + poda dataCache
GET    /api/marketing/projects/:id/reports/:month/pdf               # PDF del informe (A4 vertical con portada), generado con Chromium headless — ver concepto "PDF del informe"; 404 si el informe no fue generado
POST   /api/marketing/projects/:id/reports/:month/banner            # multipart image — banner del informe (max 5MB)
DELETE /api/marketing/projects/:id/reports/:month/banner            # elimina banner del informe

# Marketing — Objetivos (estructurados, persistentes por proyecto)
GET    /api/marketing/projects/:id/objectives                       # lista objetivos del proyecto
POST   /api/marketing/projects/:id/objectives                       # crea un objetivo (category, metric, periodicity, target + params)
PATCH  /api/marketing/projects/:id/objectives/:oid                  # edita un objetivo
DELETE /api/marketing/projects/:id/objectives/:oid                  # elimina un objetivo

# Informes — acceso público (sin auth)
GET    /api/public/report/:token                            # datos completos del informe + `siblings` (otros informes generados del proyecto, para navegar)
GET    /api/public/report/:token/pdf                        # PDF del informe publicado (mismo render que el equipo), rate limit + cache
GET    /api/public/report/:token/meta                       # metadata liviana (projectName, month, monthLabel, workspaceName, hasBanner) para los Open Graph de Vercel
POST   /api/public/report/:token/feedback                   # el cliente califica el informe (body { name?, rating 1-5, comment? }) — solo informes publicados
GET    /api/public/report-print/:printToken                 # datos del informe para la vista de impresión (token firmado de 3 min; sirve borradores) — solo lo abre el render de PDF
GET    /api/public/report-banner/:token                     # imagen de portada del informe (también usada como og:image)
GET    /api/public/logo/:slug                               # logo del workspace (usado en el hero del informe público)
GET    /api/public/proposal/:token                          # propuesta de Ventas de solo lectura — solo si status:'confirmed' (404 code PROPOSAL_DRAFT si no); con PDF final devuelve `pdf` en vez de doc/planes
GET    /api/public/proposal/:token/pdf                      # ?inline=1 — { url, expiresIn } firmada del PDF final, solo si está confirmada
POST   /api/public/leads/:token                              # intake público de Leads (ej. WP Webhooks/Contact Form 7) → crea Company+Contact+Lead; honeypot `website`; rate limit por token
GET    /api/public/wa/:slug                                  # link de seguimiento de WhatsApp: guarda el clic (utm_*, gclid/gbraid/wbraid/fbclid, referrer, landing) y redirige 302 a wa.me con "(ref: CÓDIGO)"; crawlers sin clic; rate limit 20/min por IP
GET    /api/public/wa/:slug/snippet.js                       # script para el sitio del cliente: primera visita en sessionStorage + reescribe los links a WhatsApp hacia el endpoint de arriba

# Portal de cliente — acceso público. request-code/verify-code/getPortalPublic
# y el serve de asset son sin auth; el resto exige el JWT de propósito acotado
# (clientPortalAuth) emitido tras el código OTP.
GET    /api/public/client-portal/:slug                            # meta: proyecto, branding, informes, briefs, hasContent/pendingApprovalCount
POST   /api/public/client-portal/:slug/live/request-code          # { email } — código OTP si matchea un contacto activo
POST   /api/public/client-portal/:slug/live/verify-code           # { email, code } → { token }
POST   /api/public/client-portal/:slug/live/magic-login           # { token: <magic-token> } → { token } — atajo de 72h del email de "Pedir aprobación" de Contenido, sin código
GET    /api/public/client-portal/:slug/live                       # datos en vivo cacheados (cachea al vuelo si nunca se generaron)
POST   /api/public/client-portal/:slug/live/refresh                # recalcula (cooldown 15min)
GET    /api/public/client-portal/:slug/content                     # piezas en estados portalVisible (sin internalNotes/owner/taskId)
GET    /api/public/client-portal/:slug/content/:pid                 # detalle + comentarios visibility:'client'
POST   /api/public/client-portal/:slug/content/:pid/approve         # { comment? } — requiere contacto con canApprove
POST   /api/public/client-portal/:slug/content/:pid/request-changes # { comment } (obligatorio) — requiere canApprove
POST   /api/public/client-portal/:slug/content/:pid/comments        # { body } — mensaje suelto del cliente en el hilo
GET    /api/public/client-portal/:slug/files[?parentId=]           # lista carpetas/archivos de un nivel (solo lectura, mismo repositorio ProjectFile del equipo)
GET    /api/public/client-portal/:slug/files/search?q=             # buscador global del proyecto (solo lectura)
GET    /api/public/client-portal/:slug/files/:fileId/signed-url[?inline=1]  # URL firmada de R2, vida corta (descarga del navegador / streaming de video con Range)
GET    /api/public/client-portal/:slug/files/:fileId/download[?inline=1]  # proxy a R2 — el portal ya no lo usa (todo va por signed-url), se mantiene por compatibilidad
# WhatsApp del proyecto en el portal (clientPortalAuth + requirePortalWhatsapp; ver whatsapp.md)
GET    /api/public/client-portal/:slug/whatsapp                         # { canInbox, canBot } del contacto
GET    /api/public/client-portal/:slug/whatsapp/conversations           # bandeja (permiso whatsappInbox)
GET    /api/public/client-portal/:slug/whatsapp/conversations/:id/messages
POST   /api/public/client-portal/:slug/whatsapp/conversations/:id/messages  # { content } — texto, ventana de 24 h
PATCH  /api/public/client-portal/:slug/whatsapp/conversations/:id/bot   # { botEnabled, note? } — atenderla / devolver al bot
GET    /api/public/client-portal/:slug/whatsapp/bot                     # campos editables + estado/modelo en lectura, sin costo (permiso whatsappBot)
PUT    /api/public/client-portal/:slug/whatsapp/bot                     # solo PORTAL_EDITABLE_FIELDS
POST   /api/public/client-portal/:slug/whatsapp/bot/test                # playground: 20/contacto y 50/proyecto por 24 h → 429
GET    /api/public/client-portal/:slug/whatsapp/bot/documents
POST   /api/public/client-portal/:slug/whatsapp/bot/documents           # multipart `file`
DELETE /api/public/client-portal/:slug/whatsapp/bot/documents/:docId
GET    /api/public/content-asset/:publicId                         # sin auth — asset de una pieza, servido por publicId no adivinable

# Documentos legales — acceso público (sin auth)
GET    /api/legal/:key                                      # devuelve documento legal (terms_of_service, privacy_policy)

# Billing
GET    /api/billing/status               # estado trial/suscripción del workspace
POST   /api/billing/checkout             # crea Stripe Checkout session (admin/owner)
POST   /api/billing/portal               # abre Stripe Customer Portal (admin/owner)
POST   /api/billing/webhook              # webhook Stripe (raw body, no auth)

# Super Admin (requiere isSuperAdmin)
GET    /api/superadmin/stats
GET    /api/superadmin/billing                          # MRR, ARR, tabla de todos los workspaces
GET    /api/superadmin/payments                         # historial de pagos (Stripe invoices)
GET    /api/superadmin/ai-tokens                        # uso de tokens IA por workspace/mes
GET    /api/superadmin/whatsapp-usage                   # ?month=YYYY-MM — uso/costo estimado de WhatsApp por workspace (Fase 6)
GET    /api/superadmin/serpapi-usage                    # SerpAPI: plan y búsquedas restantes (en vivo, caché 5 min, los errores NO se cachean) + nuestro consumo del mes atribuido por proyecto y el costo del cron semanal
GET    /api/superadmin/workspaces
GET    /api/superadmin/workspaces/:id
PATCH  /api/superadmin/workspaces/:id/status
PATCH  /api/superadmin/workspaces/:id/trial             # body: { until: 'YYYY-MM-DD' } — extiende/reabre el trial hasta el final de ese día (tz del workspace) y deja status=trialing; 409 con Stripe activa, suspendido/cancelado o exento
PATCH  /api/superadmin/workspaces/:id/token-limit       # body: { monthlyTokenLimit }
PATCH  /api/superadmin/workspaces/:id/storage-limit     # body: { storageLimitMb } — solo informativo/de alerta, NO bloquea subidas
PATCH  /api/superadmin/workspaces/:id/inactivity-exempt # body: { exempt } — excluir/incluir del borrado por inactividad; excluir levanta la marca
DELETE /api/superadmin/workspaces/:id/deletion-request  # cancela la eliminación programada viva (del owner o por inactividad); quitar una de inactividad reinicia el reloj
GET    /api/superadmin/inactivity                       # config del borrado por inactividad { enabled, days, graceDays, retentionDays, retentionOk }
PATCH  /api/superadmin/workspaces/:id/storage-quotas    # body: { projectFilesMaxMb?, contentStorageMaxMb?, chatAttachmentMaxMb? } — override puntual por workspace de las cuotas que SÍ bloquean subidas (null = default global, 0 = ilimitado)
GET    /api/superadmin/users                            # ?search=&limit=&offset=&status=all|active|inactive|orphan
PATCH  /api/superadmin/users/:id/toggle-active          # body: { active } — toggle de TODAS las memberships
PATCH  /api/superadmin/users/:id/toggle-daily-insight   # body: { enabled } — toggle del insight diario IA en TODAS las memberships
GET    /api/superadmin/conversion-funnel                # ?days=30 — funnel signup→trial→paid + top eventos
POST   /api/events                                      # tracking de conversión, sin auth, allowlist de nombres
POST   /api/workspaces/current/demo-project             # admin/owner: crear proyecto "Demo — Aprendé BlissTracker" a pedido (wizard de onboarding)
DELETE /api/workspaces/current/demo-project             # admin/owner: borrar proyecto "Demo — Aprendé BlissTracker"
GET    /api/superadmin/settings                         # catálogo + valores actuales de PlatformSetting
PUT    /api/superadmin/settings                         # body: { changes: { key: value, ... } } batch con validación
GET    /api/superadmin/settings/log                     # ?key=&limit= — audit log de cambios
GET    /api/superadmin/settings/cleanup-preview         # ?tables=notifications,emailLog — preview rows a borrar
POST   /api/superadmin/settings/cleanup-now             # body: { tables?: [] } — aplica cleanup inmediato con los retention actuales
POST   /api/superadmin/impersonate         # sesión de soporte atada a ese workspace; no administra la cuenta (perfil, 2FA, Google)
GET    /api/superadmin/feedback                            # TODOS los workspaces: el canal directo de los usuarios con el equipo de BlissTracker
PUT    /api/superadmin/feedback/:id/read
GET    /api/superadmin/email-logs
GET    /api/superadmin/feature-flags
POST   /api/superadmin/feature-flags
PATCH  /api/superadmin/feature-flags/:id
DELETE /api/superadmin/feature-flags/:id
GET    /api/superadmin/legal/:key                       # editar documento legal
PUT    /api/superadmin/legal/:key                       # upsert documento legal
GET    /api/feature-flags/:key                          # check flag para workspace actual (autenticado)
```



- **Finanzas (`/api/finanzas/*`)**: listado completo en `docs/claude/finanzas.md` → "Rutas".
