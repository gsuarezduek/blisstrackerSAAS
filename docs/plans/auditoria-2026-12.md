# Plan de implementación: auditoría de diciembre 2026

Plan para corregir las 10 mejoras y los arreglos chicos que encontró la auditoría del 5/12/2026 (commit `2513b070`). Está pensado para que lo ejecute una sesión de Claude Code abierta en este repo, fase por fase.

## Cómo usar este plan

- **Para arrancar una sesión:** "Leé `docs/plans/auditoria-2026-12.md` y seguí con la próxima fase pendiente."
- **Trabajar una fase por vez.** Al terminar cada paso, tildar su casilla en este archivo y commitearlo junto con el cambio.
- **Las líneas citadas son las del commit `2513b070`.** Antes de tocar un archivo, volver a leerlo: el código pudo moverse.
- **Decisiones del dueño:** algunas fases empiezan con una lista de preguntas. Hacerlas antes de escribir código; cada una trae una recomendación por defecto.
- **Reglas del repo que siguen vigentes:** las de `CLAUDE.md`, `backend/CLAUDE.md` y `frontend/CLAUDE.md`. Antes de tocar un tema, leer el `docs/claude/<tema>.md` que corresponda. `mobile/` no se lee ni se toca.
- **Commits chicos, en español** como el resto del historial: uno por arreglo. Nada de `git add -a` ni `git commit -a`, porque puede haber otras sesiones trabajando en paralelo; agregar solo las rutas propias.
- **Cada arreglo lleva su test.** Los tests actuales usan Prisma mockeado. Lo que dependa de la base real (aislamiento, índices, concurrencia) va a la suite con Postgres de la Fase 0.
- **Documentar** cada cambio de comportamiento en el `docs/claude/<tema>.md` correspondiente. Un `CLAUDE.md` solo recibe una línea si aparece una invariante nueva.
- **No se ejecutan ataques contra producción.** Las pruebas de seguridad se hacen con tests y en local.

## Orden y esfuerzo

Las estimaciones son para una persona y pueden variar. Total aproximado: **6 semanas**.

| Fase | Contenido | Mejora | Esfuerzo |
|---|---|---|---|
| 0 | Red mínima: test roto, CI, timeout de axios | 9 y 8 (parcial) | 1 día |
| 1 | Accesos a cuentas ajenas | 1 | 1 día |
| 2 | Permisos en tiempo real, privacidad y XSS | 3 | 3 días |
| 3 | Ciclo de cobro con Stripe | 2 | 3 días |
| 4 | Integridad de Finanzas | 5 | 2-3 días |
| 5 | Cálculo único de horas | 4 | 3-4 días |
| 6 | No perder el trabajo del usuario | 6 | 2-3 días |
| 7 | Cascada del chat y rankings | 7 | 2-3 días |
| 8 | Procesos automáticos confiables | 8 | 3-4 días |
| 9 | Red de ingeniería completa | 9 | 2-3 días |
| 10 | Base de UI compartida | 10 | 1 semana, gradual |
| 11 | Arreglos chicos y riesgos menores | varios | 2-3 días, intercalables |

Las fases 1 a 3 van primero y en ese orden. Desde la 4, se pueden reordenar según la necesidad del negocio. Los arreglos de la Fase 11 son independientes y sirven para completar días cortos.

## Tareas manuales del dueño (no requieren código)

- [x] **Stripe:** buscar workspaces con más de una suscripción activa y suscripciones de workspaces ya borrados. Si aparecen, cancelarlas o reembolsar a mano antes de la Fase 3. *Revisado por el dueño (2026-12-07): no hay ninguna.*
- [x] **Stripe:** anotar la versión de API configurada en el endpoint del webhook (Developers → Webhooks). Es necesaria para la Fase 3. *El endpoint live está en `2026-03-25.dahlia` (dato del dueño, 2026-12-07); el código fija `2024-04-10`. Impacto en 3.4.*
- [ ] **Railway:** buscar en los logs HTTP pedidos `POST /api/workspaces/current/members`. Ninguna pantalla usa esa ruta, así que cualquier aparición merece revisión.

---

## Fase 0 — Red mínima antes de tocar nada

**Objetivo:** que cada cambio de las fases siguientes pase por tests automáticos.

- [x] **0.1 Arreglar el test roto.** `backend/tests/integration/agentTasks.test.js:543` espera la consulta sin `project: { active: true }`, que agregó el commit `fa1c11d5`. Actualizar la expectativa (no el código) y confirmar que `npm test` del backend quede todo en verde.
  - *Hecho.* Además apareció la causa del flake de la suite (fallaba un test distinto en ~40 % de las corridas): supertest se conectaba a `127.0.0.1` y, en macOS, a veces llegaba al servidor de otro worker. Ahora se conecta por `::1` (`tests/setup.js`). 18 corridas seguidas en verde.
- [x] **0.2 CI con GitHub Actions.** Crear `.github/workflows/ci.yml` que, en cada push y pull request a `main`, corra:
  - backend: `npm ci` y `npm test` con un `DATABASE_URL` ficticio (hoy los tests no tocan la base);
  - frontend: `npm ci`, `npm run test:run` y `npm run build`;
  - web: `npm ci`, `npm run test:run` y `npm run build`.

  Excluir `mobile/`. Usar caché de npm por carpeta.
  - *Hecho* (`.github/workflows/ci.yml`). En verde sobre `main` desde el 5/12 (run 47568520831). Backend con Node 22, como Railway; frontend y web con Node 24, porque el `npm ci` de npm 10 rechaza los lockfiles generados con npm 11 (la peer opcional esbuild@0.27 de la copia de Vite que trae vitest).
- [x] **0.3 Proponer al dueño** que active "Wait for CI" en Railway y la verificación obligatoria en Vercel, para que un deploy no salga con tests rotos. Es configuración de su cuenta: no hacerlo sin su aprobación.
  - *Hecho.* El dueño activó "Wait for CI" en Railway el 5/12 (verificado: `checkSuites: true`). En Vercel decidió no hacerlo: si el build falla, Vercel ya no publica.
- [x] **0.4 Timeout global de axios.** No existe `axios.defaults.timeout`, y llamadas como `services/instagram.service.js:37-50` y `services/googleSearchConsole.service.js` pueden quedar colgadas sin límite. Definir un default (por ejemplo, 30 s) en un módulo que se cargue al arrancar el backend. Las llamadas que necesiten más tiempo (Apify, descargas grandes) lo fijan por llamada. Buscar con grep las instancias `axios.create` y los clientes HTTP que no usan axios (`fetch` nativo, SDKs) y anotarlos para la Fase 8.
  - *Hecho* (`backend/src/lib/httpDefaults.js`, cargado primero en `app.js`; test en `tests/unit/httpDefaults.test.js`). Las llamadas largas ya fijaban el suyo: Apify 180 s, PageSpeed 90 s. Solo hay una instancia `axios.create` (`lib/whatsappProvider/chakra.js`, 15 s).
  - **Para la Fase 8, clientes HTTP fuera de axios.** Con tope: `lib/claude.js` (120 s), Stripe (80 s por defecto), los dos `fetch` nativos (`revalidateSite.service.js` y `mailing/providers/resend.js`, con `AbortSignal`) y Google Analytics Data (timeouts por método de gax). **Sin tope razonable:** OpenAI (`lib/openai.js`, 10 min por defecto), AWS SDK para R2 (`objectStorage.service.js`) y SES (sin `requestTimeout`), el SDK de Resend (fetch sin timeout), nodemailer (socket de 10 min) y google-auth-library (gaxios, en 6 archivos).
- [x] **0.5 Handlers globales.** Agregar `process.on('unhandledRejection')` y `process.on('uncaughtException')` que logueen con contexto. En el segundo caso, salir de forma ordenada para que Railway reinicie.
  - *Hecho* (`backend/src/lib/processHandlers.js`, test en `tests/unit/processHandlers.test.js`, smoke test con el backend real). Cambio de comportamiento: un `unhandledRejection` ya no tira abajo el proceso, solo se loguea. El `shutdown()` de `index.js` ahora recibe el código de salida (1 por excepción; antes salía siempre con 0, y la política "on failure" de Railway no reiniciaba).

**Listo cuando:** CI corre en verde sobre `main` y el dueño sabe qué falta configurar en Railway y Vercel.

---

## Fase 1 — Cerrar tres vías de acceso a cuentas ajenas (Mejora 1)

**Decisión del dueño (preguntar antes):**
- Para el endpoint de alta directa de miembros, ¿eliminarlo o dejarlo solo para invitaciones? **Recomendado: eliminarlo**, porque ninguna pantalla ni tool de MCP lo usa.
  - *Decidido (5/12): eliminarlo.*

### 1.1 Fuga de datos al agregar un miembro
- **Evidencia:** `backend/src/routes/workspace.routes.js:41`; `controllers/workspace/members.controller.js:72-128`. `prisma.user.findFirst` sin `select` (89) y `res.status(201).json({ ...user, ... })` (114-115). La respuesta incluye hash de contraseña, `totpSecret`, DNI, CUIT y datos bancarios y de salud. Además suma a la persona sin su consentimiento y no sincroniza seats.
- [x] Confirmar de nuevo con grep que no hay llamadores (frontend, `src/mcp/`, web) y eliminar la ruta, el handler y sus tests.
  - *Hecho.* No tenía tests. También se fueron `sendWelcomeEmail` (su único llamador) y el código muerto de `updateMember` que escribía email y contraseña después de rechazarlos. Test nuevo: el POST da 404 y no toca la base.
- [x] **Defensa en profundidad:** Prisma está en 5.22 con `previewFeatures = ["omitApi"]` ya activo. Configurar un `omit` global en `backend/src/lib/prisma.js` para `user.password` y `user.totpSecret`. Buscar los lugares que necesitan esos campos (login, cambio de contraseña, 2FA, reset) y pedirlos de forma explícita con `omit: { password: false }`. Correr toda la suite.
  - *Hecho* (`lib/prisma.js` + `lib/userSecrets.js`). `checkPassword`/`hasMfa`/`readSecret` fallan cerrado si el campo no vino. Verificado contra la base local: comportamiento del omit en cada tipo de consulta, y un recorrido real de login, activación del 2FA, login con código, re-autenticación y baja del 2FA. Ese recorrido encontró una consulta olvidada (`mfa.confirm`) que los tests con mocks no veían; la guarda la frenó con un 500 en vez de saltear el 2FA.
- [x] Buscar otros `res.json` que devuelvan un `user` o `member.user` completo sin `select` y corregirlos. Anotar la lista en el commit.
  - *Hecho.* Revisé las 30 relaciones del schema que apuntan a `User` (`<relación>: true` en todo `src/`), las 33 consultas a `prisma.user` sin `select` y el SQL crudo. Ninguna serializa el `User` completo: solo lo hacía el alta directa ya eliminada. Se acotó la impersonación de SuperAdmin, que traía el legajo completo para usar `id`, `name` y `email`.
- [x] Test: ninguna respuesta de las rutas de miembros, perfil o auth contiene `password` ni `totpSecret`.
  - *Hecho* (`tests/integration/accountSecretsInResponses.test.js`): login con y sin workspace, `/auth/me`, miembros, cambio de workspace y perfil, con un mock que respeta `select` y el omit global. Prueba de mutación: si el login devuelve el hash, falla.

### 1.2 Enlace de recuperación manipulable
- **Evidencia:** `controllers/auth.controller.js:302-303` arma el link con `req.headers['x-workspace']`, y `lib/publicUrls.js` `workspaceBase` hace `https://${slug}.${appDomain()}` sin validar. Con `evil.example/` el host resultante fue el del atacante. Mismo patrón en el reenvío de verificación (~488).
- [x] En `publicUrls.js`, validar el slug con una regex estricta (`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`) y fallar si no cumple.
  - *Hecho*, con `^[a-z0-9-]{1,63}$` en vez de la del plan: bloquea igual todo lo que cambia de host, pero no rechaza un slug ya existente con guion en un borde (el registro lo permite), que rompería sus retornos de OAuth.
- [x] En el reset y el reenvío de verificación, usar el slug solo si el workspace existe y el usuario es miembro activo. Si no, usar `appUrl()`.
  - *Hecho* (`lib/memberWorkspaceSlug.js`). El cambio de email pasa por `resolveWorkspace`, así que usa `req.workspace.slug`.
- [x] Buscar todos los usos de `workspaceUrl(` y `oauthReturnBase(` cuyo slug venga de un header o del body, y aplicar el mismo criterio.
  - *Hecho.* Del request solo salían los tres links por mail. OAuth toma el slug del `state` firmado. Quedan ~20 URLs de subdominio armadas a mano, todas con slug de la base: no se pueden manipular, pero conviene pasarlas a `publicUrls` (anotado para la Fase 11).
- [x] Tests en `tests/unit/publicUrls.test.js` y en los de auth: un slug con `/`, `.`, `@` o `:` nunca termina en un link a otro host.
  - *Hecho* (`publicUrls.test.js` + `tests/integration/emailLinkHost.test.js`). Prueba de mutación: con el header crudo en el reset fallan los 3 casos maliciosos.

### 1.3 Crear un workspace saltea el 2FA y el límite de intentos
- **Evidencia:** `controllers/workspace/registration.controller.js:113-120` valida la contraseña de una cuenta existente con `bcrypt.compare`, y `247-259` emite un JWT de sesión de 12 h (con `isSuperAdmin`) sin pasar por el 2FA. Solo aplica el límite global (1000 cada 15 min), no el del login (15).
- [x] Si el email ya existe, no aceptar la contraseña en el registro: exigir una sesión válida (el usuario inicia sesión con el flujo normal, que ya pide 2FA) y crear el workspace para el usuario autenticado. Ajustar la pantalla de registro para que ofrezca "Iniciá sesión para crear otro workspace".
  - *Hecho.* 409 `ACCOUNT_EXISTS` sin comparar la contraseña ni cargar el hash. La pantalla ya consultaba `/auth/check-email` y mandaba al login; ahora también reacciona al 409.
- [x] Aplicar al registro el mismo rate limiter que al login.
  - *Hecho* (`registerLimiter`, 15 cada 15 min, instancia propia, solo en `POST /api/workspaces`).
- [x] Revisar que el mensaje de error no sea más revelador que el del login.
  - *Hecho.* El 409 dice que el email existe, algo que el registro no puede evitar y que ya exponía `/auth/check-email`. Lo que se fue es la confirmación de la contraseña. Mismo cuerpo con cualquier contraseña (test).
- [x] Tests: con cuenta con TOTP, el registro sin sesión no devuelve token; un usuario autenticado sí puede crear su workspace; el límite corta a los 15 intentos.
  - *Hecho* (`tests/integration/workspaceRegistration.test.js`, `frontend/src/tests/pages/registerAccountExists.test.jsx`). El registro no tenía ningún test.
- [x] Actualizar `docs/claude/auth.md` y `docs/claude/plataforma.md`.

**Listo cuando:** los tres caminos tienen test que los cubre y está desplegado.

---

## Fase 2 — Permisos en tiempo real, privacidad y XSS (Mejora 3)

**Decisión del dueño (preguntar antes):** *Tomada la recomendada (5/12).*
- Los endpoints de Marketing que cruzan datos entre proyectos (`routes/marketing.routes.js:86-97,376-391`), ¿muestran resúmenes de proyectos privados a propósito? **Recomendado:** que respeten la privacidad igual que el resto.

Leer antes `docs/claude/chat.md` y `docs/claude/proyectos.md`. El criterio de acceso por HTTP vive en `backend/src/lib/projectAccess.js` (`isProjectMember`, `canWrite`, `filterVisibleTasks`); el tiempo real tiene que usar el mismo.

### 2.1 Señalización de voz
- **Evidencia:** `lib/socket.js:187-190` hace `io.to(to).emit('voice:signal', ...)` con un `to` arbitrario, incluso salas `workspace:<id>` o `user:<id>` de otra empresa. En `frontend/src/context/VoiceCallContext.jsx`, `onSignal` y `getOrCreatePeer` crean el peer, agregan el micrófono y responden solos.
- [x] Servidor: reenviar `voice:signal` solo si quien envía y quien recibe están en la misma sala de voz y en el mismo workspace. Si no, descartar y loguear. *Hecho: `canRelayVoiceSignal` en `lib/socket.js`.*
- [x] Cliente: ignorar señales de quien no figure en la lista de participantes de la llamada actual. *Hecho: `knownPeersRef` en `VoiceCallContext.jsx` (un ref, porque la oferta puede llegar antes del re-render).*
- [x] Tests unitarios del handler con sockets falsos. *Hecho: `tests/unit/socketRealtime.test.js` y `frontend/src/tests/context/voiceCallSignalFilter.test.jsx`.*

### 2.2 Difusión de contenido restringido
- **Evidencia:** `webhooks/whatsapp.webhook.js:130,303` emite el mensaje completo a `workspace:<id>`, aunque por HTTP exige acceso a Ventas. `controllers/content/_shared.js:35` emite piezas completas, incluso de proyectos privados (el comentario de esa línea quedó desactualizado). Calendario hace lo mismo (`calendar.controller.js:413,571,704` y otros).
- [x] Criterio: **emitir solo identificadores y tipo de cambio**; el cliente vuelve a pedir por HTTP, que ya valida permisos. Donde el volumen lo justifique, usar salas por permiso (por ejemplo, `workspace:<id>:ventas`, a la que solo se une quien tiene acceso al módulo). *Hecho con solo ids en todos los casos, sin salas por permiso: el permiso a Ventas cambia por configuración de roles y una sala quedaría vieja hasta reconectar. WhatsApp pide una página corta (20) al llegar un mensaje al chat abierto.*
- [x] Hacer un inventario con grep de todos los `io.to(` y `emit(` del backend, clasificar cada uno (seguro o filtra datos) y corregir los que filtran. Dejar la tabla en `docs/claude/chat.md`. *Hecho: tabla "Qué viaja por el socket". Filtraban Calendario, Contenido (piezas y comentarios, con los del cliente) y WhatsApp. `tests/unit/socketBroadcastInventory.test.js` recorre `src/` y falla ante una emisión a todo el workspace sin revisar. Aceptado: `voice:presence` muestra quién está en una llamada de un canal privado (nombres, no contenido).*
  - *Además: las salas `channel:<id>` no se revalidaban cuando el acceso cambiaba después de unirse. `revalidateChannelRooms` saca a quien lo perdió (canal o proyecto que pasa a privado, baja del equipo). Pendiente: una llamada de voz en curso sigue hasta que la persona corta.*
- [x] Ajustar los listeners del frontend para que recarguen en vez de usar el payload. *Hecho: Calendario y la lista de Contenido ya recargaban; el modal de la pieza vuelve a pedir el hilo (`refreshComments`) y WhatsApp mezcla la última página por id (`lib/whatsappRealtime.js`).*

### 2.3 Handshake y bajas
- **Evidencia:** `lib/socket.js:80-120,151` usa el rol del JWT y no vuelve a validar la membresía. No existe ningún `disconnectSockets`.
- [x] En el handshake, leer de la base la membresía activa, el rol y el estado del workspace (igual que `resolveWorkspace`). *Hecho: `authenticateSocket`.*
- [x] Desconectar los sockets del usuario en ese workspace al desactivarlo, cambiarle el rol, cambiar la contraseña o revocar sesiones. Usar una sala por usuario y workspace para no cortar otras empresas. *Hecho: sala `member:<ws>:<user>`. Rol y baja cortan ese workspace; contraseña, reset y baja global de SuperAdmin cortan todo. El cliente reintenta una vez ante `io server disconnect`. Queda pendiente el editor colaborativo (`/collab`): lee la membresía al conectar pero no corta conexiones abiertas.*
- [x] Tests de cada disparador. *Hecho: `tests/unit/socketDisconnectTriggers.test.js` y `frontend/src/tests/lib/socketServerDisconnect.test.js`.*

### 2.4 Proyectos privados por otros caminos
- [x] `join-channel` (`lib/socket.js:109-120`): además de `channel.isPrivate`, validar el acceso al proyecto del canal. *Hecho: criterio único `lib/chatChannelAccess.js`, compartido por HTTP, `join-channel` y `voice:join`. `chat:typing` exige estar en la sala.*
- [x] `controllers/tasks/following.controller.js:8` `findTaskInWorkspace`: sumar el chequeo de privacidad. *Hecho: `findVisibleTask`. Además "Seguidas" filtra con `filterVisibleTasks`.*
- [x] `controllers/tasks/lifecycle.controller.js` ~895 `editTask`: verificar y corregir. *Hecho: mover a un privado y reasignar adentro de uno siguen la barrera de `create`, antes de crear el WorkDay del nuevo responsable. Las @menciones nuevas resuelven solo contra el equipo y los admins (`mentionableUsers`).*
- [x] Endpoints de Marketing entre proyectos: según la decisión del dueño. *Hecho con la opción recomendada (respetar la privacidad); el dueño pidió seguir con la fase sin objetarla. Helper `visibleProjectWhere(req)` en `lib/projectAccess.js`, aplicado a `/summary/*` (el de informes devolvía el `token` público de cada informe), pendientes, feedback y Mailing. También a todas las rutas GEO, que no cuelgan de `/projects/:id` y no miraban la privacidad. El estado de un refresco masivo lo ve quien lo pidió o un admin.*
- [x] Buscar otros `findFirst({ where: { id, workspaceId } })` sobre `Task`, `Project`, `ChatChannel` y `ContentPiece` que no apliquen la privacidad. Corregirlos o dejarlos anotados. *Hecho (inventario de unos 260 accesos, cruzados con los gates de cada ruta).*
  - *Corregido:*
    - *el ranking de juegos de métrica mostraba métricas de Marketing de privados (seguidores, gasto en anuncios) a todo el workspace; ahora los excluye;*
    - *las seis `*/auth-url` de OAuth dejaban conectar o pisar la integración de un privado ajeno; ahora filtran con `visibleProjectWhere`.*
  - *Anotado, sin tocar:*
    - *nombres de proyectos privados en el perfil de una persona y en la ficha de un agente (`projects.list` trata el nombre como no secreto);*
    - *Finanzas deja vincular un cliente a un privado.*
- [x] **Pendiente (decisión de producto):** Reuniones (participantes y to-dos), "Enviar al dashboard" de Contenido y las acciones de Ventas crean tareas en un proyecto privado para alguien de afuera del equipo, sin la regla de `create`. ¿Se les aplica la misma barrera? Recomendado: sí, con el mismo mensaje de error. *El dueño eligió la recomendada. Hecho: criterio único `privateTaskError` en `lib/projectAccess.js`, que ahora usan también `create` y `editTask`, más los to-dos de EOS (elige el proyecto en el pedido). Quien recibe la tarea puede ser también un admin/owner, que igual abre cualquier privado (antes `create` lo rechazaba). En Ventas la acción se guarda sin tarea. Anotados sin tocar: reuniones L10 y Finanzas (proyecto configurado por un admin), recurrencias y subtareas convertidas.*

### 2.5 XSS en ventanas de impresión y CSP
- **Evidencia:** `frontend/src/components/eos/personas/accountabilityHelpers.js:25-27,84-85` mete `${person}` en HTML y lo pasa a `document.write`; el backend solo hace `trim()` del nombre. Mismo patrón probable en `printVTO.js`, `printGeoAudit.js` y `printProcess.js`. El token vive en `localStorage` y `frontend/vercel.json` no define CSP.
- [x] Crear un `escapeHtml` compartido en `frontend/src/utils/` y aplicarlo en todos los HTML armados a mano. Buscar con grep `document.write`, `innerHTML`, `dangerouslySetInnerHTML` y `` `<div `` para hacer el inventario. *Hecho. Escapados: organigrama, procesos, VTO e informe GEO; este último sale de una IA que leyó un sitio ajeno. También las listas de la IA en `ReportViewer` y el color de marca de la propuesta, que entraba crudo a un `<style>`. Las notas personales (`NotesBoard`) pasan por DOMPurify. Ya estaban bien: todos los `dangerouslySetInnerHTML` (DOMPurify) y los HTML de propuestas (tenían su `esc`, ahora el compartido). Test: `printWindowsEscape.test.js`.*
- [x] Agregar en `frontend/vercel.json` los headers `Content-Security-Policy` (primero como `Content-Security-Policy-Report-Only`), `frame-ancestors 'none'` y `X-Content-Type-Options: nosniff`. Listar los orígenes reales antes: backend y websocket, R2, Stripe, Google, Giphy, fuentes, Vercel. Después de unos días sin violaciones, pasar a modo obligatorio en un commit aparte. *Hecho en Report-Only, con reportes a `POST /api/csp-report` (líneas `[CSP]` en Railway). El script inline del tema pasó a `public/theme-init.js`. `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff` y `Referrer-Policy` ya son obligatorios. **Pendiente:** pasar la CSP a obligatoria cuando no haya reportes sin explicar.*
- [x] Emails: escapar `${name}` y demás datos de usuario en `services/email/accountEmails.js` (líneas 14, 45 y siguientes) y en otras plantillas que se encuentren con grep. *Hecho: `escHtml` ahora escapa comillas. Aplicado en cuenta, invitación (el nombre del workspace llega a cualquier dirección), borrado, pagos, Ventas, Juegos, resúmenes y portal. También en los llamadores de `platformCard` que pasaban datos crudos: registro público, Stripe, trial, scraping y borrado. Queda el aviso de inactividad (`sendInactivityDeletionWarning`, línea del nombre), que es trabajo en curso de otra sesión. Test: `emailTemplatesEscape.test.js`.*

**Listo cuando:** el inventario de emisiones está documentado y sin fugas, y la CSP corre en modo Report-Only.

---

## Fase 3 — Ciclo de cobro con Stripe (Mejora 2)

**Decisiones del dueño (preguntar antes):**
1. Al cancelar Pro, ¿qué pasa con el workspace? **Recomendado:** pasa a las reglas del plan Gratis sin bloquear la lectura, que es lo que promete `web/lib/pricingData.js:83-87`.
2. Si al pasar a Gratis hay más miembros que el límite, ¿qué se hace? **Recomendado:** se bloquea la escritura hasta desactivar gente; leer, desactivar miembros y pagar siempre se puede.
3. Al borrar un workspace con suscripción paga, ¿se cancela al instante o al fin del período? ¿Con reembolso proporcional? **Recomendado:** al instante y sin reembolso automático.

Leer antes `docs/claude/billing-admin.md` y `docs/claude/deploy.md`. Probar todo con Stripe en modo test y `stripe listen` / `stripe trigger`; nunca contra cuentas reales.

- [x] **3.1 No crear una segunda suscripción.** `controllers/billing.controller.js:79-128` `createCheckout` siempre crea un checkout nuevo. Si el workspace tiene `stripeSubId` vivo (`active`, `past_due`, `trialing`, `incomplete`), devolver una sesión del Customer Portal. Ajustar `frontend/src/pages/Billing.jsx`, que muestra "Reactivar suscripción" en `past_due`.
- [x] **3.2 Ignorar eventos de suscripciones viejas.** `webhooks/stripe.webhook.js:113-165` usa solo `metadata.workspaceId`. Comparar `sub.id` con el `stripeSubId` vigente: si no coincide, registrar y no tocar el estado. Esto evita que `subscription.deleted` de una suscripción vieja deje `cancelled` a quien paga.
- [x] **3.3 Idempotencia y errores.** Crear un modelo `StripeEvent` (`id` del evento como clave única, tipo y fecha) con migración. Si el evento ya fue procesado, responder 200 sin repetir. Si el procesamiento falla, responder 500 para que Stripe reintente (hoy `stripe.webhook.js:244-249` responde 200 igual). *Hecho (migración `stripe_events`). El evento se toma al empezar y se cierra al terminar, así que un duplicado simultáneo recibe 409 en vez de procesarse dos veces; un intento colgado se retoma a los 5 minutos. Un error que reintentar no arregla (workspace borrado, objeto inexistente en Stripe) se da por procesado con 200, para que Stripe no deshabilite el endpoint. Test: `tests/unit/stripeWebhookIdempotency.test.js`.*
- [x] **3.4 Compatibilidad de versión de API.** Leer la suscripción de la factura de forma defensiva: `invoice.subscription ?? invoice.parent?.subscription_details?.subscription`. Confirmar con el dato que anotó el dueño. El cliente fija `apiVersion: '2024-04-10'` en `lib/stripe.js` y eso no cambia.
  - *Confirmado: el endpoint manda eventos en `2026-03-25.dahlia`, posterior a `2025-03-31.basil`, que es la que movió estos campos. Hoy en producción:*
    - *`invoice.payment_succeeded` e `invoice.payment_failed` cortan en `if (!invoice.subscription) break`: no se manda el mail de pago fallido a los admins ni los avisos internos, y un pago que entra no reactiva por este camino. El estado del workspace igual cambia por `customer.subscription.updated`, que lee `sub.status`.*
    - *`customer.subscription.updated` lee `sub.current_period_start/end`, que en basil pasaron a `items.data[].current_period_*`: cada evento le pone `null` a `Subscription.periodStart/periodEnd`. Se vuelven a llenar cuando corre la sincronización de Billing (`billing.controller.js`), que pide la suscripción con el cliente fijado en 2024-04-10.*
    - *Hecho: `freshObject` vuelve a pedir la sesión, la suscripción o la factura con el cliente fijado; del evento solo se usan tipo e id. `invoiceSubscriptionId` lee las dos formas por si acaso. El changelog de dahlia no toca nada de lo que usa el webhook (sus cambios son Checkout `ui_mode`, Stripe.js, Issuing y Capabilities). Test: `tests/unit/stripeWebhookApiVersion.test.js`.*
- [x] **3.5 Cancelar en Stripe al borrar el workspace.** `controllers/workspace/deletion.controller.js` `executeWorkspaceDeletion` (~155-228) borra la suscripción local sin llamar a Stripe; no hay ningún `subscriptions.cancel` en el backend. Cancelar primero en Stripe y, si falla, abortar el borrado con un error claro. Hacer lo mismo en cualquier otro camino de borrado (SuperAdmin, cierre de trial).
- [x] **3.6 Cancelado pasa a Gratis.** `middleware/workspace.js` responde 402 en `cancelled` incluso al leer, y `services/billingTier.service.js:37` nunca lo pasa a Gratis. Implementar la decisión 1 y la 2.
- [x] **3.7 `past_due` sin trampa.** Permitir siempre, aunque la escritura esté bloqueada: desactivar miembros, entrar a Billing y al portal, y exportar datos. Armar una lista blanca de rutas explícita.
- [x] **3.8 Seats y conciliación.** `syncSeatsToStripe` (`billing.controller.js:260-285`) solo loguea errores. Agregar un cron diario (con el lock de `lib/cronLock.js`) que compare, por workspace pago, el estado, `stripeSubId` y cantidad de seats contra Stripe, corrija lo seguro y avise al SuperAdmin de lo demás.
- [x] **3.9 Secreto obligatorio.** `STRIPE_WEBHOOK_SECRET || ''`: sin secreto en producción, el webhook tiene que fallar en vez de aceptar.
- [x] Tests de cada caso con eventos de ejemplo. Actualizar `docs/claude/billing-admin.md`.
  - *Falta para "Listo": ver en producción la primera corrida de la conciliación (cron 04:00 ART, logs `[StripeReconcile]`) y revisar las diferencias que reporte. Decisión tomada: los seats distintos se avisan y no se corrigen solos, porque ajustarlos cobra o acredita al cliente.*

**Listo cuando:** los casos de doble suscripción, borrado, cancelación y fallo del webhook tienen test, y la conciliación corre en producción sin diferencias inesperadas.

---

## Fase 4 — Integridad de Finanzas (Mejora 5)

**Decisión del dueño (preguntar antes):**
- Cobrar en otra moneda que la factura: ¿bloquear o convertir? **Recomendado:** bloquear ahora, y convertir con cotización cargada a mano en una segunda etapa.

Leer antes `docs/claude/finanzas.md`.

- [x] **4.1 Clave de idempotencia estable para ARCA.** `controllers/finanzas/invoices.controller.js:193` (y ~264) genera `crypto.randomUUID()` en cada pedido. El modelo ya tiene `arcaIdempotencyKey String? @unique`.
  - Generar la clave en el frontend al abrir `NewInvoiceModal.jsx` y mandarla en cada intento.
  - En el backend, validar que sea un UUID y reutilizarla. Si ya existe una factura con esa clave en el workspace, devolverla (o retomar su conciliación) en vez de emitir otra.
- [x] **4.2 Modal que no engaña.** `NewInvoiceModal.jsx:88,97-99,198`: no permitir cerrarlo mientras emite. Ante un corte o un timeout, mostrar "Estado incierto: verificando" y consultar por la clave, en vez de "No se pudo guardar".
- [x] **4.3 Borrado seguro.** `deleteInvoice` (~434) solo bloquea si hay CAE. Bloquear también los estados inciertos o pendientes. La búsqueda de nota de crédito previa tiene que incluir esos estados, no solo `authorized`.
- [x] **4.4 Saldos por moneda.** `customers.controller.js:39-45,71` suma importes sin moneda y `movements.controller.js:82-90` compara con el pendiente sin mirarla. Agrupar por moneda en `summarizeCustomer` y rechazar con 400 la imputación de un cobro en otra moneda (según la decisión). Revisar las pantallas que muestran el saldo.
  - *Hecho con conversión* (decisión del dueño: convertir ya, no bloquear). El cobro imputado a una factura de otra moneda guarda cuánto cancela en la moneda de la factura (`invoiceAppliedAmount`, con la cotización cargada a mano); los saldos, la lista, el detalle y el ledger de Clientes van por moneda. Detalle en `docs/claude/finanzas.md`.
- [x] **4.5 "Hoy" en la zona del workspace.** `new Date().toISOString().slice(0, 10)` propone mañana desde las 21:00 de Argentina en: `NewInvoiceModal.jsx:9`, `LoadMovementModal.jsx:11`, `ExtraModal.jsx:12`, `TeamPayoutModal.jsx:10`, `AdjustBalanceModal.jsx:7`, `CreditCheckModal.jsx:10`, `UpdateFundValuationModal.jsx:7`, `NextActionsList.jsx:21` y `SummaryTab.jsx:40`. Crear un helper `todayInTz(tz)` en `frontend/src/utils/` con `Intl.DateTimeFormat` y la zona del workspace. Buscar el mismo patrón en el resto del frontend y reemplazarlo.
- [x] **4.6 Doble clic.** Revisar la carga de cheques y la importación del resumen de tarjeta: deshabilitar el botón mientras envía y agregar idempotencia en el servidor (para la importación, un hash del archivo por cuenta y período).
- [x] Tests del reintento con la misma clave, el borrado bloqueado, el saldo por moneda y `todayInTz` a las 21:30 de Argentina.
  - *Hecho.* `arcaIdempotentEmission.test.js`, `financeInvoiceUncertainDelete.test.js`, `financeCustomerBalancesByCurrency.test.js` + `finanzasInvoiceConversion.test.jsx`, `todayInTz.test.js`.

**Listo cuando:** un reintento después de un corte nunca emite una segunda factura y los saldos no mezclan monedas.

---

## Fase 5 — Una sola forma de calcular horas (Mejora 4)

**Decisiones del dueño (tomadas el 20/12/2026):** tope de **10 h por sesión**; los **meses cerrados no se tocan** (la regla nueva vale para lo completado desde el 1/12/2026). Además, a pedido del dueño: cuando una sesión quedó corriendo (la cerró el sistema o pasó el tope), al volver a entrar la app le pregunta a la persona cuánto trabajó y la corrige (paso 5.7).

**Decisiones del dueño (preguntar antes):**
1. ¿Cuál es el tope razonable para una sesión olvidada abierta? **Recomendado:** 10 h por sesión, en lugar de 8 h por toda la vida de la tarea.
2. ¿Se recalculan los informes de meses ya cerrados o solo los nuevos? Los informes mensuales ya enviados a clientes van a mostrar otros números. **Recomendado:** recalcular solo desde el mes en curso y documentar el cambio.

Leer antes `docs/claude/tareas.md` y `docs/claude/agentes-ia.md` (lo que se cobra incluye el tiempo de agente; lo que evalúa a la persona, no).

**Evidencia:**
- `backend/src/lib/timeMetrics.js:183-190` `taskMins` = fin − inicio − pausas, con tope de 480 min por **toda** la tarea. La usan Reportes, Productividad y el informe mensual (`services/monthlyReport/aggregate.js` ~402).
- `lib/taskTime.js` `taskWorkedMinutes` suma sesiones sin tope (Realtime). `frontend/src/utils/format.js` `completedMinutes` no tiene tope ni usa sesiones (Dashboard). El email semanal usa otra variante.
- Cierres que no suman la pausa en curso: `controllers/content/dashboard.controller.js` ~59, `controllers/ventas/leads.controller.js` ~445 y `controllers/workspace/members.controller.js` ~344-352 (que además no cierra sesiones). El camino correcto es `tasks/lifecycle.controller.js:580-583`.
- Comprobado: 6 h por día durante 3 días dan 8 h; 30 min más 5 días en pausa, cerrada al reasignar, dan 8 h.

**Pasos:**
- [x] **5.1 Helper único `closeTask()`** en `lib/` que cierre la sesión abierta, sume la pausa en curso y deje los campos coherentes. Usarlo en los tres caminos malos y en `lifecycle`. Tests de cada camino.
- [ ] **5.2 Reparar datos:** script idempotente que cierre las sesiones colgadas de tareas ya completadas (fin = `completedAt`). Correrlo primero en modo simulación y mostrarle al dueño cuántas filas toca.
  - *Script listo, falta correrlo:* `backend/scripts/repair-hanging-sessions.js` (simulación por defecto, `--apply` para escribir). Cierra toda sesión abierta de una tarea que no está en curso: completada → `completedAt`, pausada/bloqueada → `pausedAt`, otra → dura 0. Idempotente; probado en local en una transacción deshecha. Falta correrlo contra una copia de la base y mostrarle los números al dueño.
- [x] **5.3 Restricción en la base:** índice único parcial de una sesión abierta por tarea y persona en `TaskSession` (migración). Antes, verificar que no haya duplicados que la hagan fallar.
  - *Hecho.* Índice único parcial `one_open_session_per_task` (`TaskSession.taskId` con `endedAt` null). La sesión no guarda la persona, pero la tarea tiene un solo responsable: una por tarea es lo mismo. La misma migración cierra antes las abiertas duplicadas que hubiera (cada una donde empieza la siguiente), así no falla en el deploy; probado en local. Suma `autoClosed` y `reviewedAt` para el aviso de la 5.7.
- [x] **5.4 Cálculo único** en `lib/` (por ejemplo, `workedMinutes(sessions, { from, to, capPerSession })`): suma sesiones recortadas al período y aplica el tope por sesión. Revisar si quedan tareas viejas sin sesiones y definir la regla para ellas.
  - *Hecho* como `taskMins(task)` (no `workedMinutes(sessions, { from, to })`): sin recorte por período, porque los minutos van al día en que se completó la tarea y recortar por período les sumaría minutos a meses cerrados. Las tareas sin sesiones y las completadas antes del 1/12/2026 siguen con la fórmula vieja.
- [ ] **5.5 Comparar antes de cambiar:** script de solo lectura que calcule, para el último mes cerrado, las horas por proyecto y persona con la fórmula vieja y con la nueva. Correrlo contra una copia de la base (no contra producción) y mostrarle al dueño las diferencias más grandes.
  - *Script listo, falta correrlo:* `backend/scripts/compare-worked-minutes.js [--month=AAAA-MM]` (solo lectura; por defecto el último mes cerrado): horas por persona y por proyecto con la fórmula vieja y con la nueva, las diferencias más grandes primero. Correrlo después del 5.2, contra la misma copia.
- [x] **5.6 Migrar** Reportes, Productividad, informe mensual, Realtime, email semanal y Dashboard a la función única. El frontend recibe los minutos ya calculados desde el backend en vez de recalcularlos.
  - *Hecho*, salvo un punto: el frontend repite la regla en `utils/format.js` en vez de recibir el número del backend (no hay un serializador único de tareas), con los mismos casos de test de los dos lados. Ver `docs/claude/tareas.md`.
- [x] **5.7 Sesión que quedó corriendo** (pedido del dueño): el cron de medianoche marca lo que cierra (`autoClosed`); al volver a entrar, la app le pregunta a la persona cuánto trabajó en esas sesiones (y en las de más de 10 h) y la corrige o la confirma (`reviewedAt`, sin tope). Meses cerrados no se tocan. La pausa por inactividad corta la sesión en el último momento con actividad, no 2 h después.
  - *Hecho.* Ver "Sesión que quedó corriendo" en `docs/claude/tareas.md`.
- [x] Actualizar `docs/claude/tareas.md` con la regla y la fecha del cambio.

**Listo cuando:** todas las pantallas muestran el mismo número para la misma tarea y el dueño aprobó las diferencias.

---

## Fase 6 — Que nadie pierda lo que escribió (Mejora 6)

**Decisión del dueño (preguntar antes):**
- Renovar la sesión, ¿en silencio mientras haya actividad, o pidiendo la contraseña en un modal sin salir de la pantalla? **Recomendado:** renovación silenciosa mientras haya actividad, con un tope absoluto (por ejemplo, 7 días).
- **Decidido (21/12/2026):** renovación silenciosa mientras haya actividad, con tope absoluto de **30 días** desde el último ingreso real.

- [x] **6.1 Renovación de sesión.** Hoy el JWT dura 12 h sin renovación (`auth.controller.js:35`). Agregar `POST /api/auth/refresh`: si el token es válido y la sesión no fue revocada, emite uno nuevo (respetando el tope). El frontend lo llama cuando falta poco para vencer y hubo actividad.
- [x] **6.2 Un 401 no recarga la página.** El interceptor de `frontend/src/api/client.js` borra el token y hace `window.location.href = '/login'`. Cambiarlo por un modal de reingreso que conserve el estado de la pantalla; al reingresar, reintentar el pedido.
- [x] **6.3 Falla de red no es logout.** `AuthContext.jsx:21-37`: si `/auth/me` falla por red o 5xx, conservar el token y mostrar "Reintentando conexión". Solo un 401 real cierra la sesión.
- [x] **6.4 Volver adonde estaba.** Guardar la ruta original en `?next=`, validada para que sea una ruta interna, y usarla después del login.
  - *Hechos 6.1 a 6.4.* Ver "Sesión: renovación, vencimiento y reconexión" en `docs/claude/auth.md`. Diferencias: la sesión que vence pide contraseña (y 2FA) en un modal; quien entra con Google va al login de siempre, porque Google no acepta el subdominio como origen. Al abrir la app con un token vencido no se muestra el modal (no hay nada que conservar): va al login, con `?next=`. La ruta de vuelta cruza el login central (otro dominio) guardada en `sessionStorage` del subdominio.
- [x] **6.5 Autoguardado sin pérdida.** `hooks/useDebouncedCommit.js` cancela el timer al desmontar. Hacer que guarde lo pendiente al desmontar o cerrar (`ContentPieceModal.jsx:150-164,190`), y avisar con `beforeunload` si hay cambios sin guardar. Si falla el PATCH, no restaurar el valor viejo (`useContentPieces.js:88`): conservar el borrador y mostrar "No se guardó · Reintentar". Agregar el indicador "Guardando / Guardado / Error".
  - *Hecho.* La lista sigue revirtiendo si el PATCH falla (refleja lo que hay en el servidor); lo que se conserva es el borrador del campo, que no se pisa mientras haya cambios sin guardar. Ver `docs/claude/contenido.md`.
- [x] **6.6 Errores visibles.** "Iniciar ahora" en `AddTaskModal.jsx` ~363-368 ignora el error: mostrarlo y explicar que ya hay otra tarea en curso. EOS limpia el texto aunque falle el guardado: limpiar solo si se guardó. Hacer un inventario con grep de `catch {}` y `catch (e) {}` vacíos en acciones del usuario; corregir los que esconden una falla y dejar los inofensivos.
  - *Hecho.* "Iniciar ahora" deja el modal abierto con el motivo ("se agregó como pendiente, pero no se pudo iniciar: …"). Los "agregar rápido" de EOS (To-Dos, Rocas, Asuntos) y de Reuniones del proyecto limpian solo si se guardó; si no, muestran el error. Inventario de catch vacíos: había 191; 54 venían después de una escritura y se corrigieron 30, que eran acciones del usuario: Dashboard (limpiar o sacar de Seguimiento, reanudar la tarea autopausada), Marketing (borrar análisis, briefs, auditorías, preguntas, competidores y corridas; ignorar y restaurar pendientes; agregar keyword; borrar una base de Mailing; el modal de crear varias tareas ahora cuenta las que fallan y no se cierra solo), EOS (guardar la reunión, iniciar la evaluación), Preferencias (módulos, mail semanal, pizarra, insight), avatar del perfil y SuperAdmin (landing, Apify, avatares). Quedan a propósito: marcas de leído, logout, record-login, analytics, sincronizaciones de fondo (Stripe, Onboarding), el vínculo de un hallazgo de GEO con su tarea, el seguimiento automático al delegar y las cargas de datos.
- [x] **6.7 Respuestas fuera de orden.** Las pestañas de Marketing pueden mostrar datos del proyecto anterior: agregar `key={projectId}` y cancelar pedidos viejos con `AbortController`.
  - *Hecho* con la `key` (`ProjectScoped`), sin `AbortController`: con el remonte, la respuesta vieja cae en un componente desmontado y no pinta nada. Cancelar los pedidos de forma genérica haría saltar los `catch` con avisos falsos, y hacerlo bien pide tocar cada pedido de ~20 pestañas. Ver `docs/claude/marketing.md`.
- [ ] Tests con Vitest de interceptor, AuthContext y `useDebouncedCommit`. Probar a mano en un viewport de 375 px.
  - *Tests hechos* (ver `docs/claude/testing.md`). Falta la prueba a mano en 375 px.

**Listo cuando:** vencer la sesión, cortar la red o cerrar un modal con texto a medio guardar no hace perder nada.

---

## Fase 7 — Cascada del chat y rankings (Mejora 7)

Leer antes `docs/claude/chat.md`.

**Evidencia:**
- `frontend/src/context/ChatContext.jsx` recarga `/chat/channels` ante `chat:message`, `chat:unread`, `chat:read`, `notification:new` y `connect`, sin debounce.
- `useChannelConversation.js:107` marca leído y vuelve a recargar.
- `chat.controller.js:689` emite `chat:read` a todo el workspace, y `508-509` emite cada mensaje al canal y al workspace.
- Cálculo sobre el código: GETs por mensaje = U + 2V + U·V. Con 15 conectados y 5 mirando el canal, son unos 100.
- `chat.controller.js:95` pide `messages take: 1` por canal, ordenando por `id`, y el índice es `(channelId, createdAt)`.

**Pasos:**
- [x] **7.1** Antes de cambiar nada, contar en local los pedidos por mensaje con 3 o 4 pestañas abiertas, para tener una línea de base real. No inventar números. *Hecho con `backend/scripts/measure-chat-requests.js` (Chrome headless, una persona por pestaña): 4 pestañas con 2 mirando #general → 18–20 pedidos por mensaje (16 `GET /chat/channels`, 2 `POST /read`, 2 avatares); 8 pestañas con 3 mirando → 37–41; ráfaga de 5 mensajes con 4 pestañas → 90.*
- [x] **7.2** Emitir `chat:read` solo a la sala del usuario que leyó.
- [x] **7.3** En `ChatContext`, agrupar las recargas (debounce de 300-500 ms) y aplicar los cambios con los datos del evento (no leídos, último mensaje) en vez de recargar la lista. *Después de 7.2 + 7.3: 2 pedidos por mensaje con 4 pestañas, 3 con 8, 10 en la ráfaga de 5 (solo los `POST /read` de quienes miran el canal).*
- [x] **7.4** Último mensaje por canal: guardar `lastMessageAt` y `lastMessageId` en `ChatChannel`, actualizados en la misma transacción del envío (migración con backfill). Agregar el índice `(channelId, id)` o alinear el orden con el índice existente. *Hecho: `lib/chatLastMessage.js` (transacción, puntero solo hacia adelante, se corrige al borrar), migración `20261221200000_chat_channel_last_message` con backfill e índice `(channelId, id)`. La lista de canales mantiene la forma de `lastMessage`.*
- [x] **7.5 Gamification:** `controllers/gamification/scoring.controller.js:94` calcula los rankings en serie y sin caché, y `gamification.service.js:245` consulta por proyecto. Cachear por workspace unos minutos, juntar las consultas por proyecto en una sola y subir el polling de `useActiveGames.js:82` de 60 s a 5 min o pasarlo a un evento. *Hecho: métricas en una consulta para todos los proyectos (baseline de seguidores con `DISTINCT ON`), rankings en paralelo y cacheados 3 min por juego con invalidación al votar, entregar, cargar puntos o editar equipos, y polling a 5 min más el evento `gamification:changed`.*
- [x] **7.6** Repetir la medición de 7.1 y dejar los dos números en el commit. *Con 7.2–7.5 aplicados (21/12): 4 pestañas con 2 mirando → 2 pedidos por mensaje (antes 18–20); 8 con 3 mirando → 3 (antes 37–41); ráfaga de 5 con 4 pestañas → 10 (antes 90). Lo que queda es un `POST /read` por cada pestaña que mira el canal: no depende de cuántos estén conectados en otras pantallas. Una corrida de 4 pestañas dio 4 (un pedido periódico que cayó en la ventana); repetida con el detalle por endpoint, dio 2 las dos veces.*

**Listo cuando:** un mensaje genera pocos pedidos, cada vez menos dependientes de cuántos están conectados, y la medición lo muestra.

---

## Fase 8 — Procesos automáticos confiables (Mejora 8)

**Decisión del dueño (preguntar al llegar a 8.5):**
- ¿Mover los crons a un segundo servicio en Railway? Tiene costo mensual. **Recomendado:** sí, después de 8.1 a 8.4.
- **Decidido (2026-12-26): no, por ahora.** Hay pocos workspaces y uno solo con mucho uso; con 8.1 a 8.4 hechas, un deploy ya no deja la cadena mensual a medias. Se retoma si aparecen las señales anotadas en `crons.md`.

Leer antes `docs/claude/crons.md`.

- [x] **8.1 Cierre ordenado.** `index.js:63-79` espera `server.close()` antes de guardar los documentos colaborativos y nunca cierra Socket.IO; con un websocket abierto, el callback no llega. Orden nuevo: dejar de aceptar crons, guardar los documentos de Hocuspocus, `io.close()`, `server.close()`, liberar leases y `prisma.$disconnect()`, todo con un tope de tiempo. *Hecho: `lib/gracefulShutdown.js` (5 s por paso, 15 s en total). En local, con dos websockets abiertos, cierra en ~50 ms.*
- [x] **8.2 Registro de ejecuciones.** Modelo `JobRun` (job, período, alcance —por ejemplo, proyecto—, estado, intentos, error, inicio y fin) con clave única `(job, period, scopeId)`. La cadena mensual (`MONTHLY_CHAIN`, `index.js` ~309-350, 18 trabajos en serie) registra cada paso por proyecto y saltea lo ya hecho. *Hecho: `JobRun` + `lib/jobRuns.js`; los 15 pasos que recorren proyectos o workspaces registran cada uno. Probado en local contra la base: la segunda corrida saltea lo hecho.*
- [x] **8.3 Recuperación.** Un cron que corra cada hora los días 1 a 3 de cada mes y complete los `JobRun` pendientes o fallidos, con un máximo de intentos. *Hecho: `recoverMonthlyChain` a los :30 de cada hora (1° desde las 02:30, días 2 y 3), misma lease que la cadena; tope de 3 intentos por alcance.*
- [x] **8.4 Trabajos colgados.** Al arrancar, pasar a `failed` los registros en `running` más viejos que un umbral, en los servicios que usan ese patrón (buscar `status: 'running'`). Poner tope al polling de `CanibalizacionTab.jsx`. Revisar los 48 `setImmediate`: los que hacen trabajo importante pasan a `JobRun` o a la cola. *Hecho: `lib/staleJobs.js` pasa a error los 10 análisis con fila `pending`/`running` sin novedad en 30 min, al arrancar y cada 15 min (solo al arrancar no alcanza: en un deploy la instancia nueva arranca con la vieja todavía trabajando). Canibalización deja de consultar a los 10 min y avisa. De los ~40 `setImmediate`, los análisis quedan cubiertos por el barrido y los avisos se pueden perder sin daño. Quedan como deuda, anotada en `crons.md`, la respuesta del bot de WhatsApp y el push a Google Calendar, que se pierden en silencio. Tocan un módulo que otra sesión está editando y piden cuidar las respuestas dobles.*
- [x] **8.5 Servicio de crons separado** (según la decisión): mismo código, con una variable `PROCESS_ROLE=web|worker` que decide qué se arranca. El servicio web deja de correr crons. *No se hace por decisión del dueño (ver arriba). Ni siquiera se programó `PROCESS_ROLE`: cuando haga falta es un cambio chico y conviene hacerlo con el código de ese momento.*
- [x] **8.6 Cola de PDF y zip.** Revisar la cola única de PDF (que un cliente no frene a los demás) y pasar el zip de hasta 200 facturas a un trabajo en segundo plano con aviso al terminar. *Hecho: la cola única se revisó y ya es justa entre clientes, porque las tandas encolan de a un PDF por vez; una cola por turnos no cambiaba nada y se descartó. Queda fijado con un test y con la regla en `crons.md` (no encolar tandas en paralelo). El zip pasó a `FinanceExportJob`: 202, progreso en la tabla, se baja solo al terminar, aviso `FINANCE_EXPORT` en la campana, R2 por 24 h y purga horaria. Sin R2 sigue en el momento.*
- [ ] Actualizar `docs/claude/crons.md`.

**Listo cuando:** un deploy en plena cadena mensual no deja proyectos sin procesar.

---

## Fase 9 — Red de ingeniería completa (Mejora 9)

**Decisión del dueño (preguntar antes):**
- ¿Qué servicio de monitoreo de errores usar? Manda datos a un tercero. **Recomendado:** Sentry con `sendDefaultPii: false` y limpieza de datos personales.
- **Decidido (2026-12-26): Sentry.**

- [x] **9.1 Monitoreo** en backend y frontend, sin datos personales en los eventos (sin email, sin cuerpo de requests, sin tokens). Agregar el release con el hash del commit. *Hecho: `lib/monitoring.js` en cada lado, apagado sin DSN. Llegan los 5xx, los crons que fallan, `uncaught`/`rejection` y el ErrorBoundary. Todo pasa por un limpiador con los mismos casos en back y front. Release = commit de Railway/Vercel. **Falta del dueño:** crear el proyecto en Sentry y cargar `SENTRY_DSN` en Railway y `VITE_SENTRY_DSN` en Vercel.*
- [x] **9.2 Health check de disponibilidad.** `/api/health` es estático. Agregar `/api/health/ready`, que consulta la base, para monitoreo externo. No usarlo como healthcheck de Railway, para que una caída de la base no provoque reinicios en cadena. *Hecho: `lib/healthReady.js` (`SELECT 1`, tope de 3 s, 503 sin detalles, límite propio). Railway sigue con `/api/health`. **Falta del dueño:** dar de alta un monitor externo que mire `/api/health/ready`.*
- [x] **9.3 Tests contra Postgres real.** Una suite aparte (`backend/tests/db/`), con un servicio Postgres en GitHub Actions y `prisma migrate deploy`. Entre 15 y 20 tests: aislamiento entre workspaces en las rutas principales, proyectos privados, idempotencia de facturas y de eventos de Stripe, índice de una sesión abierta y cálculo de horas. *Hecho: 18 tests en `tests/db/` (job `backend-db` en CI). **Desvío del plan:** la base sale de `prisma db push` + `scripts/apply-partial-indexes.js` y no de `migrate deploy`, porque la cadena no corre desde cero. Una mutación sin los índices hace fallar sus tests. Hallazgo: la base local de desarrollo no tiene `one_active_task_per_user` ni `FinanceTask_generated_origin_key`; el script los aplica.*
- [x] **9.4 Lint.** ESLint en backend y frontend con pocas reglas (`no-unused-vars`, `react-hooks`, `no-undef`) en modo aviso y un tope de avisos que solo pueda bajar. Agregarlo a CI. *Hecho: `npm run lint` en los dos y en CI, tope 79 (backend) y 113 (frontend). `no-undef` y `rules-of-hooks` quedaron como error porque hoy dan 0: un global sin definir o un hook condicional es un bug, no estilo. Los avisos son variables sin usar, dependencias de efectos y 10 `eslint-disable` que sobran; se limpian de a poco bajando el tope. Detalle en `docs/claude/deploy.md`.*
- [x] **9.5 Dependencias.** Correr `npm audit --omit=dev` en backend y frontend. Primero, `npm audit fix` sin cambios mayores; después, uno por uno: `multer`, `ws`, `axios`, `nodemailer`, `dompurify`, `react-router-dom`, `@tiptap/core`, `prosemirror-view` y `puppeteer-core`. Un commit por paquete, con tests en verde. El aviso crítico de `cross-spawn` afecta solo a Windows. *Hecho: el `audit fix` cerró multer, ws, axios, dompurify, prosemirror-view y `cross-spawn`. Después, de a uno y con tests en verde: tiptap 3.35, nodemailer 11, puppeteer-core 26 con Chromium 158, react-router-dom 7 y happy-dom 21. De paso salieron tres cosas. (1) `svix` y `zod` no estaban declarados y llegaban como dependencias de otros paquetes: con el `resend` nuevo el backend no habría arrancado. Ahora hay un test que lo cuida. (2) nodemailer 11 rechaza las direcciones mal formadas con `EENVELOPE`, y eso cortaba el lote SMTP. (3) DOMPurify 3.5 no saneaba en happy-dom, aunque en Chrome sí; se agregó un shim de test. Frontend y `web/`: 0 avisos de producción. Backend: de 56 a 20, sin críticos. Lo que queda está anotado en `docs/claude/deploy.md`: la cadena de `cheerio`, sin arreglo publicado, y los cambios mayores de `@anthropic-ai/sdk`, `zod` y `archiver`, que conviene hacer de a uno. Falta verificar en Railway, después del deploy, que el PDF de un informe salga bien con Chromium 158.*
- [x] **9.6 Dependabot** con actualizaciones mensuales agrupadas. *Hecho: `.github/dependabot.yml` para backend, frontend, `web/` y las Actions de CI, con grupos que suben juntos (tiptap; puppeteer + Chromium). `mobile/` queda afuera porque está congelada. Para que los avisos de seguridad abran PR sin esperar al mes, el dueño tiene que prender "Dependabot security updates" en la configuración del repo.*
- [ ] Actualizar `docs/claude/testing.md` y `docs/claude/deploy.md`.

---

## Fase 10 — Base de UI compartida (Mejora 10)

**Decisión del dueño (preguntar antes):**
- El botón principal (blanco sobre naranja) tiene un contraste de entre 2,3 y 2,9; el mínimo es 4,5. ¿Oscurecer el naranja de los botones o pasar el texto a oscuro? **Recomendado:** usar un tono más oscuro para los botones y mantener la marca en lo demás.

- [ ] **10.1 `<Modal>` único** en `frontend/src/components/ui/`, con `role="dialog"`, `aria-modal`, foco atrapado y devuelto, Escape y una confirmación si hay cambios sin guardar al cerrar con clic afuera.
- [ ] **10.2 `ConfirmDialog` y avisos** para reemplazar `confirm()` y `alert()` (184 líneas).
- [ ] **10.3 `<ErrorState>`** ("No se pudo cargar · Reintentar") para que una falla no parezca "no hay datos". Primer caso: `pages/Proyectos.jsx:222-226`.
- [ ] **10.4 Migrar por etapas:** Finanzas (empezando por `NewInvoiceModal.jsx`), tareas (`TaskCommentsModal.jsx`, `AddTaskModal.jsx`) y Contenido. Después, el resto de los 158 `fixed inset-0`, de a poco.
- [ ] **10.5 Celular:** en `TaskCommentsModal.jsx:529`, la caja de comentarios tiene que quedar visible aunque la descripción o la checklist sean largas. Las acciones que hoy aparecen solo con hover tienen que verse en pantallas táctiles. Probar a 375 px.
- [ ] **10.6 Contraste** según la decisión, en los tokens de Tailwind.
- [ ] **10.7** `InactivityModal` dice 60 min y el hook usa 120: unificar el número.

---

## Fase 11 — Arreglos chicos y riesgos menores

Independientes entre sí; un commit cada uno.

- [ ] **Recordatorio de Ventas** (`services/salesReminders.service.js:61-69`): usa `d - 1`, así que el envío de ayer bloquea el de hoy, y no filtra por workspace. Usar el inicio del día en la zona del workspace y filtrar por workspace.
- [ ] **Edición de licencias** (`controllers/rrhh/vacation.controller.js` `editRequest`, ~220-285): al cambiar fechas, tipo o estado de una licencia, ajustar `vacationDays` por la diferencia, dentro de una transacción.
- [ ] **`tzSuffix`** (`rrhh.controller.js:72-85`): tabla fija sin horario de verano y con la clave literal `DEFAULT_TZ`. Reemplazarla por `Intl.DateTimeFormat`.
- [ ] **Imágenes en la base:** no traer logo ni banner en `superadmin/workspaces.controller.js`, `services/trialLifecycle.service.js:270` y `middleware/clientPortalAuth.js:25` (usar `omit` o `select`).
- [ ] **`lib/safeUrl.js`:** cubrir IPv6 mapeado a IPv4 y el DNS rebinding (resolver, validar la IP y conectarse a esa IP).
- [ ] **`services/projects.service.js:24-36`:** validar que `memberIds` y `serviceIds` sean del mismo workspace.
- [ ] **Webhook de WhatsApp:** en producción, rechazar si falta el secreto de firma.
- [ ] **OTP del portal:** `crypto.randomInt` en lugar de `Math.random`.
- [ ] **`sessionRevoked`:** si falla la base, responder 503 en vez de dejar pasar.
- [ ] **Mailing:** clave de idempotencia en los lotes de Resend.
- [ ] **WhatsApp:** evitar que la automatización le escriba dos veces al mismo contacto (candado o clave única por contacto y paso).
- [ ] **URLs de subdominio armadas a mano** (~20: billing, informes, digests, portal, `connectionCatalog`, impresión de PDF): pasarlas a `lib/publicUrls.js`. Su slug sale de la base, así que no es una vulnerabilidad; es la convención del repo.
- [ ] **Pausa automática por zona horaria** (`index.js` ~238-260): hoy corre a las 00:00 de Argentina para todos. Hacerlo por la zona de cada workspace. Pesa solo si hay clientes fuera de Argentina; consultar al dueño la prioridad.

---

## Para más adelante (no entra en este plan)

Son prerrequisitos para correr más de una instancia del backend. Conviene encararlos juntos cuando el volumen lo pida:
- Socket.IO con adapter de Redis; salas de voz, intentos de 2FA y del portal, sesiones MCP y rate limiters fuera de la memoria del proceso.
- Hocuspocus con persistencia compartida.
- Token de sesión en cookie `httpOnly` en lugar de `localStorage`.
- Caché de datos en el frontend (por ejemplo, TanStack Query) para dejar de pedir y manejar errores pantalla por pantalla.
- Zona horaria por workspace en las 49 líneas del backend que la tienen fija.
