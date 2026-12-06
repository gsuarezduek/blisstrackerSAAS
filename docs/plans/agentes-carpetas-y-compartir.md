# Plan: equipos abiertos, carpetas de agentes y agentes compartidos

> Plan armado el 5/12/2026 desde otra sesión, sin escribir código. Antes de implementar, leer
> `docs/claude/agentes-ia.md`, `docs/claude/mcp.md` y "Modelo de acceso" en `docs/claude/proyectos.md`,
> y verificar contra el código lo que acá se da por hecho. Si algo del código contradice el plan, manda el código: avisar al dueño.

## Objetivo

La pantalla **Preferencias → Agentes IA → "Tus tokens"** (`frontend/src/pages/preferences/agents.jsx`) es hoy una
lista plana donde cada agente muestra abiertos su recordatorio y sus canales. Con muchos agentes (uno por tarea y por
proyecto) se vuelve inmanejable. El dueño quiere:

1. **Equipos abiertos:** cualquier persona que ya esté en el equipo de un proyecto puede sumar personas y agentes a ese equipo. Hoy solo un admin.
2. **Carpetas de agentes** (un solo nivel). El nombre es libre o es un proyecto existente; si la carpeta está vinculada a un proyecto, los agentes que van en ella se suman solos al equipo de ese proyecto.
3. **Agentes compartidos:** marcar un agente como "compartible con el equipo" y cargar su URL (el link para compartir de Grok), para que otra persona lo vea en el proyecto y lo agregue a su propia cuenta de Grok.

## Decisiones del dueño

- Un solo nivel de carpetas, sin subcarpetas.
- Sumar personas y agentes a un equipo ya no es solo de admin: puede cualquiera que **ya sea miembro** del equipo de ese proyecto (los admins y el owner siguen pudiendo siempre).
- El agente compartible empieza **apagado**. Si se enciende, se puede cargar la URL. Esto se configura en la misma pantalla donde se crea el token.

## Decisiones tomadas por defecto (confirmar con el dueño antes de cerrar cada fase)

- **Las carpetas son personales:** cada usuario ordena sus propios agentes. La pantalla es "Tus tokens".
- **La asociación que crea una carpeta vive mientras el agente esté en ella.** Sacarlo de la carpeta, desvincular la carpeta del proyecto o borrarla quita esa asociación, pero solo la que puso la carpeta, nunca una cargada a mano desde el proyecto.
- **No hay sincronización inversa:** si alguien suma un agente a un proyecto desde el proyecto, el agente no se mueve de carpeta.
- Vincular una carpeta a un proyecto sigue la misma regla que el punto 1: hay que ser miembro de ese proyecto (o admin).

---

## Fase 1: equipos abiertos a sus miembros

> **Estado (5/12/2026): implementada, sin commitear.** `PUT /api/projects/:id/team` + `services/projectTeam.service.js`
> (compartido con el `PUT /:id` de admin, ahora aplica la lista como diff). La pregunta abierta se resolvió con la
> propuesta: un miembro saca agentes y se saca a sí mismo; sacar a otras personas sigue siendo de admin. **Falta que el
> dueño lo confirme.** No hay tools MCP que editen el equipo (solo la conversión de un lead crea uno nuevo). Detalle en
> "Quién edita el equipo", `docs/claude/proyectos.md`.

Es independiente y chica. Conviene hacerla primero porque la Fase 2 se apoya en esa regla.

**Hoy:** `router.put('/:id', workspaceAdminOnly, projects.update)` (`backend/src/routes/projects*.js`). `memberIds` y
`agentIds` viajan en el mismo `PUT` que el nombre, `active`, la URL, etc. (`controllers/projects/projects.controller.js`, ~L199
en adelante; `ADDED_TO_PROJECT` se notifica ahí, ~L308).

**Cambio:**
- Endpoint propio para el equipo, por ejemplo `PUT /api/projects/:id/team` con `{ memberIds?, agentIds? }`. Gate: admin/owner **o** `ProjectMember` de ese proyecto. Todo lo demás del proyecto sigue siendo solo de admin.
- Sacar la lógica de equipo del `update` a una función compartida (en `services/projects.service.js` o `_shared.js`) para que el `PUT /:id` de admin y el endpoint nuevo usen la misma validación: cada agente vivo de **ese** workspace, cada persona miembro activo del workspace, y la misma notificación `ADDED_TO_PROJECT` a las personas que se suman.
- Proyectos privados (`isPrivate`): pueden sumar quienes ya son miembros del proyecto y los admins. Nadie de afuera.
- Frontend: mostrar el editor del equipo (Resumen/Ajustes de la ficha del proyecto) también a los miembros del proyecto, no solo a los admins. Ubicar con grep dónde se condiciona hoy por rol.
- MCP: si alguna tool modifica el equipo, revisar que pase por la misma regla (si va por `apiBridge`, la hereda del endpoint).
- **Pregunta abierta:** ¿un miembro también puede **sacar** a otros? Propuesta: sacar agentes sí, y a uno mismo también. Sacar a otras personas sigue siendo de admin. Confirmar.

**Tests:** un miembro suma a una persona y a un agente (ok y notificación), un no miembro recibe 403, un admin sigue pudiendo, un agente de otro workspace o revocado es rechazado, y en un proyecto privado alguien de afuera recibe 403.

---

## Fase 2: carpetas de agentes

> **Estado (5/12/2026): implementada.** Migración `agent_folders`, `services/agentFolders.service.js`,
> `/api/agent-folders`, `folderId` en `/api/mcp-tokens` y la pantalla nueva. Decisiones por defecto aplicadas tal
> cual (carpetas personales; la asociación vive mientras el agente esté en la carpeta; sin sincronización inversa).
> Además: una carpeta archivada no aporta proyecto (archivar = salir, desarchivar = entrar, con la misma validación
> que vincular) y solo se puede vincular a un proyecto **activo**. El caso "sumarlo a mano cuando ya estaba por la
> carpeta → `viaFolder: false`" no tiene camino en la UI (un agente que ya está en el equipo no se ofrece para
> agregar), así que no se implementó. Arrastrar y soltar salió barato (HTML5, solo computadora). Falta probarla a
> 375px en un navegador real. Detalle en "Carpetas de agentes", `docs/claude/agentes-ia.md`.

### Datos (migración)

```
AgentFolder
  id, workspaceId, userId (dueño), name, projectId?, sortOrder, archivedAt?, createdAt, updatedAt
  user      → Cascade
  workspace → Cascade
  project   → SetNull   (si el proyecto se borra, la carpeta queda libre con su nombre)
  @@index([workspaceId, userId])

McpToken.folderId  Int?  → AgentFolder, onDelete SetNull   (un agente, una carpeta o ninguna)

ProjectAgent.viaFolder  Boolean @default(false)   (true = la creó una carpeta; false = cargada a mano)
```

- `name` se guarda siempre. Si la carpeta está vinculada, la UI muestra `project.name` en vivo. Al renombrar un proyecto, actualizar también `AgentFolder.name` de las carpetas vinculadas, para que si después el proyecto se borra la carpeta conserve un nombre actual.
- No repetir nombres en las carpetas de un mismo usuario y workspace (comparar sin distinguir mayúsculas, en el controller) ni vincular dos carpetas propias al mismo proyecto.
- Sumar las notas del modelo a `docs/claude/schema-notes.md` y `docs/claude/migrations.md`.

### Reglas de sincronización (un solo servicio, por ejemplo `services/agentFolders.service.js`, en transacción)

- **Agente entra a una carpeta vinculada a P:** si no existe `ProjectAgent(P, agente)`, se crea con `viaFolder: true`. Si ya existía a mano, no se toca (no se degrada a `viaFolder`).
- **Agente sale de una carpeta vinculada a P** (lo movés a otra, a "Sin carpeta", se borra o archiva la carpeta): se borra `ProjectAgent(P, agente)` **solo si** `viaFolder: true`.
- **Se vincula una carpeta libre a P:** se aplica la regla de entrada a todos sus agentes vivos.
- **Se desvincula o se cambia el proyecto de una carpeta:** salida del viejo y entrada al nuevo.
- **Alguien saca al agente desde el proyecto:** se borra la fila venga de donde venga. El agente sigue en la carpeta. No volver a crear la fila sola hasta que el agente se mueva de nuevo o se vuelva a vincular la carpeta.
- **Alguien lo suma a mano desde el proyecto cuando ya estaba por la carpeta:** pasar `viaFolder` a `false`, porque ahora alguien lo pidió explícitamente.
- Al vincular, validar la regla de la Fase 1: el dueño de la carpeta es miembro del proyecto o es admin. Los agentes revocados no se suman (ya se filtran en la lectura, igual que hoy).
- Desactivar a un miembro ya borra sus `ProjectAgent`. Sus carpetas quedan (son de su usuario).
- **Proyecto inactivo (`active=false`):** la carpeta muestra el aviso "Proyecto inactivo" y sugiere archivarla. No se tocan los vínculos.

### API

- `GET /api/agent-folders`: mis carpetas, con su proyecto (`id`, `name`, `active`) y la cantidad de agentes.
- `POST /api/agent-folders` `{ name, projectId? }`.
- `PATCH /api/agent-folders/:id` `{ name?, projectId? | null, sortOrder?, archived? }`.
- `DELETE /api/agent-folders/:id`: los agentes pasan a "Sin carpeta". La respuesta, o un `GET` previo, informa cuántos agentes dejarían qué equipo, para que el diálogo de confirmación lo diga.
- Mover: `PATCH /api/mcp-tokens/:id` con `{ folderId }` (solo el dueño), y un mover en bloque `POST /api/agent-folders/:id/agents` `{ agentIds }`.
- `POST /api/mcp-tokens` acepta `folderId`, y el token nace en esa carpeta.
- Las sugerencias de proyectos al crear o vincular salen de los proyectos activos donde el usuario es miembro (todos, si es admin). Ver si alcanza el endpoint de proyectos existente.
- `folderId` y `folder` van en `/mcp-tokens` (lo del dueño). **No** van en el roster `/api/agents`: las carpetas son personales.

### UI: Preferencias → Agentes IA

- Se mantiene la tarjeta de arriba (URL del servidor MCP y explicación).
- **"Tus agentes"** con una barra: buscador (por nombre y descripción), "+ Nueva carpeta" y "+ Generar token" (con selector de carpeta, que por defecto toma la carpeta abierta).
- **Nueva carpeta / vincular:** un solo campo. Al escribir, sugiere proyectos (con su ícono). Si elegís uno queda vinculada; si no, aparece "Crear carpeta «X»".
- **Secciones por carpeta**, plegables (estado recordado en localStorage). Encabezado: nombre, insignia con link al proyecto si está vinculada, cantidad de agentes y menú "⋯" (Renombrar, Vincular/Desvincular proyecto, Archivar, Eliminar). "Sin carpeta" va al final. Las archivadas quedan detrás de un toggle, igual que hoy los revocados.
- **Fila compacta por agente:** `AgentAvatar` (glifo y color), nombre, `RoleBadge`, descripción en una línea, último uso e íconos de estado (webhook, despertador, compartido y alerta de salud de `TokenAlert`). Menú "⋯": **Mover a…**, Rotar token, Revocar.
- **Al hacer clic se despliega** lo que hoy está siempre abierto: recordatorio, `AgentChannels`, `TokenAlert` y la sección "Compartir" de la Fase 3.
- Los revocados siguen como hoy: un toggle global, fuera de las carpetas.
- "Mover a…" desde el menú es el camino principal porque funciona en el celular. Arrastrar y soltar en la computadora, solo si sale barato.
- Probar a 375px.

**Tests:** el servicio de sincronización (todos los casos de arriba, sobre todo que no borre una asociación cargada a mano), los permisos (no podés mover un agente ajeno ni vincular una carpeta a un proyecto donde no estás) y la forma de la respuesta de `/mcp-tokens`.

---

## Fase 3: agentes compartidos con el equipo

> **Estado (5/12/2026): implementada.** Migración `agent_sharing`, `shareable`/`shareUrl` en `PATCH /api/agents/:id`
> (dueño o admin; la UI solo en Preferencias), `shapeAgent` enmascara la URL con el switch apagado. El equipo del
> proyecto lee lo compartido del roster (`useAgentRoster`) y no de `includeDetails`, para no exponer la URL en las
> respuestas de proyectos. Preguntas abiertas: **1 sigue sin verificar** (el texto del botón quedó en condicional);
> 2 resuelta como la propuesta (no se registra quién lo agregó); 3 fuera de alcance.

**Cómo lo usa el dueño hoy:** arma un agente en Grok, lo comparte, y alguien de su equipo lo abre y lo agrega en su propia
interfaz de Grok. Falta que en BlissTracker se vea qué agentes se pueden compartir y que la otra persona lo agregue desde ahí.

### Datos (migración)

```
McpToken.shareable  Boolean @default(false)
McpToken.shareUrl   String?
```

- `shareUrl` solo con `https://`. Aceptar cualquier dominio (puede no ser Grok), validado con el mismo criterio que los otros links del sistema.
- Si se apaga `shareable`, la URL se conserva pero no se expone.

### Dónde se configura

- En la fila desplegada del agente (Preferencias → Agentes IA), sección **"Compartir con el equipo"**: un switch que dice "¿Es un agente que podés compartir con el equipo?", apagado por defecto. Al encenderlo aparece el campo de la URL con su explicación ("Pegá el link para compartir de tu agente en Grok").
- Lo edita el dueño. Ver si también un admin, siguiendo la regla de `PATCH /api/agents/:id`, que hoy permite al dueño o a un admin/owner.

### Dónde se ve

- `shapeAgent` (`controllers/agents.controller.js`) **enumera** los campos: sumar `shareable` y `shareUrl` (este último solo si `shareable`) y actualizar `tests/unit/agentIdentity.test.js`, que fija la forma.
- Insignia **"Compartido"** y botón **"Agregar a mi cuenta"** (abre `shareUrl` en una pestaña nueva) en:
  - el equipo del proyecto (Resumen y Ajustes),
  - la ficha del agente (`/agentes/:id`, `pages/AgentProfile.jsx`),
  - el bloque "Agentes de IA" de Admin → Equipo (`components/admin/AgentsTeamBlock.jsx`).
- En Preferencias → Agentes IA, una sección **"Agentes del equipo que podés agregar"**: los agentes compartibles de otras personas en los proyectos donde soy miembro, con su dueño, sus proyectos y el botón.
- Respetar el enmascarado de proyectos privados que ya existe: alguien que no es miembro de un proyecto privado no ve sus agentes por ahí.

### Preguntas abiertas (resolver antes o durante la fase)

1. **Sin verificar:** cuando un compañero agrega a su Grok un agente compartido, ¿ese agente usa el conector MCP **del compañero** (su propio token, y las acciones quedan a su nombre) o no tiene conector? Lo esperable es que cada uno necesite su propio token. Si es así, el botón debería avisar: "Para que trabaje en BlissTracker, conectalo con tu propio token desde Preferencias → Agentes IA". Probarlo con una llamada real antes de escribir ese texto.
2. ¿Hace falta registrar quién lo agregó (por ejemplo, una marca "Ya lo agregué")? Propuesta: no por ahora. No hay forma de confirmar que realmente lo agregó en Grok.
3. "Que otra persona pueda pedirle cosas a mi agente" **dentro de BlissTracker** (delegarle una tarea a un agente ajeno desde `DelegateAgentModal`, que hoy muestra solo "mis agentes") es otra funcionalidad: cambia quién es responsable de la tarea y quién recibe los bloqueos. Queda fuera de este plan salvo que el dueño la pida.

---

## Fase 4 (opcional): extras de gestión

> **Estado (6/12/2026): implementada.** Duplicar (`POST /api/mcp-tokens/:id/duplicate`) copia lo que dice el plan
> salvo el link para compartir, que apunta al agente original (la copia queda compartible sin link). Limpieza:
> "Dormido" a los 30 días, filtro, selección múltiple con `bulk-revoke` y `bulk-move`, que actúan solo sobre lo
> seleccionado que está a la vista.

- **Duplicar agente:** crea "SEO – Proyecto B" copiando descripción, rol, color, recordatorio, canales (sin el secreto del webhook: generar uno nuevo) y `shareable` de otro agente, con un token nuevo revelado una vez, y permite elegir la carpeta.
- **Limpieza:** marcar agentes "dormidos" (sin uso hace más de 30 días), y revocar o mover varios a la vez con selección múltiple.

---

## Documentación al cerrar cada fase

- `docs/claude/agentes-ia.md`: carpetas, `viaFolder` y agentes compartidos.
- `docs/claude/proyectos.md`: nueva regla de quién edita el equipo.
- `docs/claude/api-routes.md`, `schema-notes.md`, `migrations.md` y `testing.md`.
- Ayuda dentro de la app: `frontend/src/data/wikiContent.js` (sección "Agentes IA (MCP)", que hoy dice que el equipo lo edita el admin) y `frontend/src/lib/howToCatalog.js`.
- Respetar los límites de tamaño de los `CLAUDE.md` (el detalle va en `docs/claude/`).
