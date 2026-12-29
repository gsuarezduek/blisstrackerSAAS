// Contenido del Wiki de BlissTracker. Estático y versionado junto al código:
// el Wiki evoluciona en el mismo commit donde se agrega/cambia cada feature.
//
// Estructura:
//   WIKI_CATEGORIES = [{ id, label, icon, articles: [Article] }]
//   Article = {
//     id,                 // único en todo el Wiki (usado en la URL ?article=<id>)
//     title,
//     audience,           // 'todos' | 'admin'
//     module,             // null | 'marketing' | 'eos' | 'contenido' | 'calendario' | 'ventas' | 'finanzas' | 'mcp'  (badge informativo)
//     summary,            // una línea (buscador + lista)
//     body,               // markdown (ver components/docs/wikiMarkdown.jsx)
//     tips?,              // string[]  → callout "Para empezar"
//     params?,           // [{ name, desc }] → tabla de parámetros
//     related?,          // string[] de ids de otros artículos
//   }

// Fecha de última actualización del Wiki (YYYY-MM-DD). Actualizar al cambiar el contenido.
// Se muestra al inicio del Wiki como referencia para el equipo.
export const WIKI_LAST_UPDATED = '2026-12-04'

export const WIKI_CATEGORIES = [
  // ── Primeros pasos ────────────────────────────────────────────────────────
  {
    id: 'primeros-pasos',
    label: 'Primeros pasos',
    icon: '🚀',
    articles: [
      {
        id: 'que-es-blisstracker',
        title: '¿Qué es BlissTracker?',
        audience: 'todos',
        module: null,
        summary: 'El sistema operativo de tu agencia: tareas con foco, proyectos, marketing, RRHH y EOS en un solo lugar.',
        body: `BlissTracker es una plataforma para equipos —pensada especialmente para agencias de marketing— que combina un gestor de tareas con foco diario, fichas de proyectos, métricas de marketing, RRHH y el sistema de gestión EOS.

La idea central es simple: en lugar de llenar listas infinitas con prioridades artificiales y fechas que generan ansiedad, BlissTracker te ayuda a responder una sola pregunta cada mañana: **¿qué es lo importante que tengo que hacer hoy?**

## Las piezas grandes

- **Tareas y foco diario** — creás tareas concretas, destacás hasta 3 como tu foco del día y ejecutás de a una por vez.
- **Proyectos** — cada cliente o iniciativa es un proyecto con su ficha, links, situación y briefs.
- **Marketing** — métricas reales de GA4, SEO, redes sociales y Ads, con informes mensuales para el cliente *(módulo opcional)*.
- **EOS** — el sistema de gestión empresarial de *Traction* completo *(módulo opcional)*.
- **RRHH** — legajos, vacaciones, puntualidad e historial de ingresos.
- **IA** — un asistente que te da un insight diario y resúmenes semanales.

## Multi-tenant

Cada empresa es un **workspace** con su propio subdominio (\`tuempresa.blisstracker.app\`). Tus datos nunca se mezclan con los de otro workspace.`,
        tips: [
          'Arrancá por el Dashboard: ahí vive tu día.',
          'Leé el artículo "Tu primer día" para entender el flujo básico en 2 minutos.',
        ],
        related: ['tu-primer-dia', 'glosario'],
      },
      {
        id: 'tu-primer-dia',
        title: 'Tu primer día',
        audience: 'todos',
        module: null,
        summary: 'El Dashboard, la jornada laboral (WorkDay) y el carry-over de tareas explicados paso a paso.',
        body: `Cuando entrás al **Dashboard**, BlissTracker abre automáticamente tu **jornada del día** (WorkDay): una por persona, por workspace y por día calendario.

## El flujo de la mañana

1. **Revisá el Dashboard** — ahí ves tus tareas de hoy.
2. **Mirá las pendientes** — lo que quedó de días anteriores aparece arrastrado (carry-over).
3. **Elegí tus 3 tareas clave** y destacalas — son tu foco real del día.

Si no definís tu foco, el día se desordena solo.

## Carry-over

Las tareas que ayer quedaron en \`PENDING\`, \`PAUSED\` o \`BLOCKED\` se trasladan solas al día siguiente. No se pierde nada y no tenés que recrearlas. Las completadas quedan en el historial.

## Cerrar la jornada

Cuando terminás el día podés **cerrar la jornada**. Eso cierra tu sesión. Al día siguiente, al entrar de nuevo al Dashboard, se abre una jornada nueva con tus pendientes ya arrastradas.`,
        tips: [
          'No cargues más de 10 tareas por día: el resto va al Backlog.',
          'Una sola tarea puede estar "En progreso" a la vez — es a propósito.',
        ],
        related: ['que-es-blisstracker', 'estados-de-tarea', 'tareas-destacadas', 'backlog'],
      },
      {
        id: 'glosario',
        title: 'Glosario',
        audience: 'todos',
        module: null,
        summary: 'Workspace, proyecto, tarea, backlog, jornada, rol… los términos clave en una línea.',
        body: `- **Workspace** — tu empresa dentro de BlissTracker. Tiene su subdominio, miembros y datos aislados.
- **Miembro** — una persona dentro del workspace. Tiene un rol de permisos y un rol de equipo.
- **Rol de workspace** — \`owner\`, \`admin\` o \`member\`. Define qué puede administrar.
- **Rol de equipo** — el rol funcional (ej. Diseñador, Project Manager). Es solo una etiqueta, no da permisos.
- **Proyecto** — un cliente o iniciativa. Agrupa tareas, ficha, links y briefs.
- **Tarea** — una acción concreta a ejecutar. Tiene un estado y opcionalmente está destacada.
- **Jornada (WorkDay)** — tu día de trabajo. Una por persona y por día.
- **Backlog** — planificación futura: lo que no es prioridad hoy.
- **Destacada** — una de tus (máximo 3) tareas foco del día.
- **Insight diario** — la sugerencia que te da la IA cada día.
- **Módulo** — una sección opcional que el admin activa (Marketing, EOS).`,
        related: ['que-es-blisstracker', 'modelo-acceso-proyectos'],
      },
    ],
  },

  // ── Tareas ────────────────────────────────────────────────────────────────
  {
    id: 'tareas',
    label: 'Tareas',
    icon: '✅',
    articles: [
      {
        id: 'escribir-una-tarea',
        title: 'Escribir una buena tarea',
        audience: 'todos',
        module: null,
        summary: 'Una tarea tiene que poder ejecutarse sin pensar. Acción concreta, no un tema vago.',
        body: `Una buena tarea es una **acción concreta** que podés ejecutar sin tener que volver a pensar qué significa.

## Mal ❌

- Ver campaña
- Trabajar en web
- Revisar cliente

Son temas, no acciones. Cuando las leés mañana no sabés qué hacer exactamente.

## Bien ✅

- Ajustar presupuesto campaña Meta cliente X
- Diseñar 3 placas para Instagram cliente Y
- Enviar propuesta por mail a cliente Z

> Regla final: si una tarea no está clara, no se va a hacer.

## Asignar a otra persona

Al crear una tarea elegís a quién se la asignás. Podés asignarla a cualquier integrante **activo del workspace**, sea o no del equipo del proyecto. El selector los agrupa en "Equipo del proyecto" y "Otros del workspace".`,
        tips: [
          'Empezá cada tarea con un verbo en infinitivo: "Diseñar…", "Enviar…", "Ajustar…".',
          'Si una tarea tiene varios pasos grandes, partila en varias.',
        ],
        related: ['estados-de-tarea', 'tareas-destacadas', 'modelo-acceso-proyectos'],
      },
      {
        id: 'estados-de-tarea',
        title: 'Estados de una tarea',
        audience: 'todos',
        module: null,
        summary: 'PENDING → IN_PROGRESS → PAUSED / BLOCKED / COMPLETED. Cómo y cuándo usar cada uno.',
        body: `Cada tarea pasa por estados. La regla de oro: **no mentirte con los estados**.

## Los estados

- **Pendiente** (\`PENDING\`) — todavía no la empezaste.
- **En progreso** (\`IN_PROGRESS\`) — estás trabajando en esto ahora mismo. Solo **una** tarea puede estar en progreso a la vez.
- **Pausada** (\`PAUSED\`) — pausa temporal, la vas a retomar.
- **Bloqueada** (\`BLOCKED\`) — no podés avanzar por algo externo. Hay que registrar el **motivo**, y se notifica a los miembros del proyecto.
- **Completada** (\`COMPLETED\`) — terminado.

## Las transiciones

1. Una tarea \`PENDING\` la **iniciás** → pasa a \`IN_PROGRESS\`.
2. Desde \`IN_PROGRESS\` podés **pausar**, **bloquear** o **completar**.
3. Una \`PAUSED\` se **retoma** y una \`BLOCKED\` se **desbloquea** → vuelven a \`IN_PROGRESS\`.

## Por qué una sola "En progreso"

Para evitar la multitarea. Si arrancás una tarea y ya tenías otra en progreso, el sistema no te deja: primero cerrá o pausá la anterior.`,
        params: [
          { name: 'motivo (bloqueo)', desc: 'Obligatorio al bloquear. Se notifica a los miembros del proyecto.' },
        ],
        tips: [
          'Si no podés avanzar, bloqueá con motivo en vez de simular progreso.',
          'Bloquear no es malo: hace visible qué te está frenando.',
        ],
        related: ['escribir-una-tarea', 'atajos-de-teclado', 'tareas-destacadas'],
      },
      {
        id: 'tareas-destacadas',
        title: 'Tareas destacadas (foco del día)',
        audience: 'todos',
        module: null,
        summary: 'Hasta 3 tareas destacadas. La estrella verde/amarilla/roja es el único indicador de prioridad.',
        body: `Podés destacar hasta **3 tareas a la vez**. Son tu foco real del día y aparecen en la sección "Destacadas: Foco del día".

La estrella tiene 3 niveles de color que vos elegís según urgencia/importancia:

- 🟢 **Verde** (1)
- 🟡 **Amarilla** (2)
- 🔴 **Roja** (3)

No hay un campo de "prioridad" aparte: la estrella **es** el indicador de prioridad. Mantener el límite de 3 te obliga a elegir qué importa de verdad hoy.`,
        params: [
          { name: 'starred', desc: 'Entero 0–3. 0 = sin destacar, 1 = verde, 2 = amarilla, 3 = roja. Máximo 3 tareas destacadas simultáneas.' },
        ],
        tips: ['Si querés destacar una cuarta tarea, primero sacá una de las 3 actuales.'],
        related: ['estados-de-tarea', 'backlog'],
      },
      {
        id: 'backlog',
        title: 'Backlog',
        audience: 'todos',
        module: null,
        summary: 'Planificación futura: lo que no es prioridad hoy. No es un cementerio de tareas olvidadas.',
        body: `El Backlog **no es** una acumulación de tareas ni un lugar donde van a morir las cosas que no hiciste. **Sí es** planificación: lo que no es prioridad hoy pero querés tener anotado.

Las tareas de backlog no aparecen en tu foco del día. Cuando llega el momento, las traés al día de hoy con "Agregar a hoy" y se enganchan a tu jornada.

La IA entiende el backlog como "planificación semanal, no prioridad inmediata" y por eso nunca te sugiere borrarlas.`,
        tips: [
          'Usá el backlog para sacarte cosas de la cabeza sin sobrecargar el día.',
          'Revisá el backlog una vez por semana para subir lo que ya es prioridad.',
        ],
        related: ['tu-primer-dia', 'tareas-futuras-recurrentes'],
      },
      {
        id: 'tareas-futuras-recurrentes',
        title: 'Tareas futuras y recurrentes',
        audience: 'todos',
        module: null,
        summary: 'Programá una tarea para una fecha futura, o creá una serie que se repite (diaria, semanal, mensual, anual).',
        body: `Al crear una tarea tenés dos opciones extra, debajo del botón, que son mutuamente excluyentes.

## Tarea futura (una sola vez)

Le ponés una **fecha de aparición**. Hasta que llega esa fecha, la tarea no aparece en tu foco, backlog ni en el proyecto: queda guardada en la sección **Futuras** del Dashboard (colapsable, al final). Cuando querés adelantarla usás "Traer a hoy".

Si elegís una fecha de hoy o anterior, se trata como una tarea normal.

## Tarea recurrente

Creás una plantilla que se repite:

- **Diaria**, **semanal** (podés elegir varios días de la semana), **mensual** o **anual**.
- Opcionalmente una fecha de fin (si no, no termina nunca).

Cada repetición es una tarea normal con un badge 🔁. La próxima ocurrencia aparece sola el día que corresponde —sin que tengas que hacer nada— y si una no la completaste, queda como carry-over normal: la siguiente igual se genera.

## Editar o borrar una serie

Cuando tocás una tarea recurrente, te pregunta el alcance:

- **Solo esta** — afecta únicamente esa ocurrencia.
- **Esta y todas las siguientes** — actualiza la plantilla y las futuras no completadas (o las borra).

Las ocurrencias ya completadas conservan su historial.`,
        params: [
          { name: 'frecuencia', desc: 'daily | weekly | monthly | annual.' },
          { name: 'días de la semana', desc: 'Solo en semanal. Podés elegir varios (multi-día).' },
          { name: 'fecha de fin', desc: 'Opcional. Vacío = se repite indefinidamente.' },
        ],
        tips: ['Usá recurrentes para rituales: reporte semanal, revisión mensual de campañas, etc.'],
        related: ['backlog', 'estados-de-tarea'],
      },
      {
        id: 'comentarios-menciones',
        title: 'Comentarios y menciones',
        audience: 'todos',
        module: null,
        summary: 'Cualquier miembro puede comentar cualquier tarea. Mencioná con @ para notificar.',
        body: `Cualquier integrante del workspace puede comentar cualquier tarea, sea o no suya.

## Notificaciones

- Cuando comentás, se notifica al **dueño de la tarea** y a quienes ya habían comentado.
- Si mencionás a alguien con **@nombre**, esa persona recibe una notificación de mención (sin duplicar con la del comentario).

Cada tarjeta de tarea muestra la cantidad de comentarios. Hacé click para abrir el hilo.`,
        tips: ['Usá @ para pedir algo puntual a un compañero sin sacarlo de su foco.'],
        related: ['notificaciones'],
      },
      {
        id: 'atajos-de-teclado',
        title: 'Atajos de teclado',
        audience: 'todos',
        module: null,
        summary: 'N para una tarea nueva, Cmd/Ctrl+K para ir a cualquier lado y ? para ver todos.',
        body: `Los atajos funcionan en cualquier página dentro del workspace.

- **N** — nueva tarea.
- **Cmd/Ctrl + K** — el buscador: escribí el nombre de una sección, un proyecto, una persona, un canal o una tarea (también por su número) y andá directo.
- **Cmd/Ctrl + B** — abre y cierra la pizarra de notas.
- **?** — ayuda con todos los atajos.
- **Esc** — cierra la ventana abierta.

Los atajos de una sola letra no se disparan mientras estás escribiendo en un campo.

**Ya no hay atajos de navegación con Shift** (Shift+D, Shift+Y…) ni de acciones de tarea (Shift+C para completar, Shift+P para pausar…): en la práctica no se usaban. Para moverte está el buscador, y las acciones de cada tarea están en sus botones.`,
        tips: ['Tocá ? en cualquier momento para ver el catálogo completo.'],
        related: ['estados-de-tarea'],
      },
    ],
  },

  // ── Proyectos ───────────────────────────────────────────────────────────
  {
    id: 'proyectos',
    label: 'Proyectos',
    icon: '📁',
    articles: [
      {
        id: 'modelo-acceso-proyectos',
        title: 'Proyectos y modelo de acceso',
        audience: 'todos',
        module: null,
        summary: 'El equipo del proyecto es una etiqueta, no una barrera. Cualquiera del workspace puede ver y asignar tareas.',
        body: `Un **proyecto** agrupa el trabajo de un cliente o iniciativa: sus tareas, su ficha (info, links, situación), sus briefs y, si está activo el módulo Marketing, sus métricas.

## El equipo es una etiqueta, no un candado

El "equipo del proyecto" marca **quiénes trabajan principalmente** en él, pero no limita el acceso:

- Cualquier integrante del workspace puede **ver cualquier proyecto**.
- Cualquiera puede **crear y asignar tareas** en cualquier proyecto, sin pasar a ser del equipo.

Lo que sí es solo para miembros del proyecto (o admins) es **editar la ficha**: links, situación, info y briefs.`,
        tips: ['Si colaborás puntualmente en un proyecto ajeno, asignate la tarea sin sumarte al equipo.'],
        related: ['mis-proyectos', 'ficha-proyecto', 'glosario'],
      },
      {
        id: 'mis-proyectos',
        title: 'Proyectos',
        audience: 'todos',
        module: null,
        summary: 'El directorio de proyectos del workspace: los tuyos y el resto, con un filtro para ver solo los tuyos.',
        body: `La página **Proyectos** es el directorio completo del workspace. Arriba, el selector **Todos / Míos** decide qué se lista (se recuerda para la próxima vez), y abajo las tarjetas se agrupan en:

1. **Mis proyectos** — donde sos parte del equipo.
2. **Otros proyectos del workspace** — el resto, que también podés ver y en los que podés crear tareas.

**Los proyectos destacados viven en la barra lateral**, siempre a la vista: la estrella de cada tarjeta los agrega o los saca de ahí. Es una preferencia tuya — destacar un proyecto no le cambia nada a nadie más. Si preferís verlos arriba de todo también acá, elegí "Destacados primero" en el orden.

Un puntito rojo indica que el proyecto tiene tareas bloqueadas. Si sos admin, al pie están los **archivados**.`,
        params: [
          { name: 'destacado (estrella)', desc: 'Preferencia personal booleana. No afecta a otros usuarios. Los destacados se listan en la barra lateral.' },
          { name: 'Todos / Míos', desc: 'Qué proyectos se listan. Se recuerda en este navegador; abre en "Todos".' },
        ],
        related: ['modelo-acceso-proyectos', 'ficha-proyecto'],
      },
      {
        id: 'ficha-proyecto',
        title: 'Ficha del proyecto: Info, Links, Situación y Briefs',
        audience: 'todos',
        module: null,
        summary: 'Toda la documentación del proyecto: datos, enlaces, contexto y los cuestionarios de relevamiento.',
        body: `Dentro de cada proyecto hay varias pestañas de documentación.

## Ajustes → Módulos de la cuenta

No todas las cuentas llevan marketing ni calendario de contenido. En **Ajustes** prendés o apagás **Marketing** y **Contenido** para ese proyecto:

- **Marketing apagado** — el proyecto no aparece en la sección Marketing (ni en su selector, ni en su buscador, ni en los informes) y la ficha deja de pedir sitio web e integraciones de Google y redes.
- **Contenido apagado** — el proyecto no aparece en el calendario de contenido ni sus piezas en el buscador.

Apagar **no borra nada**: lo que ya estaba cargado vuelve a aparecer si lo prendés. Lo puede cambiar un admin o cualquiera del equipo del proyecto.

## Info

Datos del proyecto: el **sitio web** (se usa para los análisis de marketing) y las **conexiones** de redes sociales (Instagram, Facebook, LinkedIn, Twitter, TikTok, YouTube). Solo se muestra si la cuenta tiene **Marketing** prendido.

## Links

Enlaces útiles del proyecto (drive, documentos, etc.). Cualquier miembro puede agregar o borrar.

## Situación

Notas de contexto sobre el estado del cliente/proyecto, en el **Resumen**. Funciona por **hojas** que se van juntando: siempre ves la última y la editás con autoguardado. Con **+ Nueva hoja** arrancás una en blanco y la anterior queda guardada, de solo lectura — las flechas ‹ › junto a "+ Nueva hoja" navegan entre todas las hojas en el mismo lugar, así no se pierde lo que se escribió antes. Si querés un título, ponelo dentro de la hoja (por ejemplo como encabezado). Una hoja la puede borrar quien la creó o un admin.

## Briefs

Cuestionarios de relevamiento del cliente. Son **modulares**: no hace falta completar todos. Hay seis tipos:

- **Marca** — el documento madre, transversal. Se completa una sola vez.
- **Orgánico**, **Meta Ads**, **Web**, **SEO/SEM**, **CRM** — uno por servicio.

Cada brief muestra su progreso (X/Y campos) y un estado: Sin empezar / En progreso / Completo (≥80% de campos). El admin puede apagar la sección Briefs globalmente desde Preferencias.`,
        tips: [
          'Cargá el sitio web en Info: sin él no funcionan GEO, SEO ni el Health Score.',
          'Arrancá siempre por el brief de Marca: el resto asume que ya está completo.',
          'Si una cuenta no lleva marketing ni contenido, apagá esos módulos en Ajustes: deja de pedirte datos que no vas a usar.',
        ],
        related: ['marketing-intro', 'contenido-intro', 'preferencias'],
      },
      {
        id: 'ficha-proyecto-resumen',
        title: 'Ficha del proyecto: Resumen, Reuniones y Nube',
        audience: 'todos',
        module: null,
        summary: 'La pestaña Resumen responde "¿cómo está esta cuenta?"; Reuniones registra cada encuentro con tiempo y to-dos; Nube guarda los archivos.',
        body: `La ficha del proyecto se abre en la pestaña **Resumen**. Las demás pestañas son Tareas, Reuniones, Nube, Briefs, Links y accesos, Horas y Ajustes.

## Resumen

Responde de un vistazo **cómo está la cuenta**: situación de la cuenta (se guarda sola), lo que **necesita atención** (tareas bloqueadas y su motivo), quién está **trabajando ahora**, la última y la próxima reunión, horas del mes contra las contratadas, el estado del contenido, links, equipo y servicios. Cada bloque te lleva a su pestaña.

## Reuniones

Cada reunión registra fecha, título opcional, tipo (**equipo** o **cliente**), notas y to-dos con responsable.

- Antes de empezar, sumá a los **participantes** (quien crea la reunión queda agregado solo).
- Al **Iniciar**, cada participante pasa a tener una tarea "en reunión" en curso: el tiempo cuenta para el proyecto y para sus horas. Ningún participante puede tener otra tarea en curso en ese momento.
- Al **Finalizar**, esas tareas se completan y los **to-dos con responsable se envían solos a su dashboard** como tareas del proyecto. Tildar la tarea tilda el to-do.

## Nube

El repositorio de archivos del proyecto, con carpetas. Los adjuntos de las tareas se guardan acá solos, en \`Tareas / <Mes> / <tarea>\`. Podés compartir una carpeta con un link público.`,
        tips: [
          'Usá la Situación de la cuenta como "estado en dos líneas": cualquiera del workspace la puede actualizar.',
          'Cargá los to-dos de la reunión con responsable: al finalizarla llegan solos al dashboard de cada uno.',
        ],
        related: ['ficha-proyecto', 'links-y-accesos', 'proyectos-privados', 'calendario'],
      },
      {
        id: 'links-y-accesos',
        title: 'Links y accesos del proyecto',
        audience: 'todos',
        module: null,
        summary: 'Los links del cliente y las credenciales de sus cuentas, cifradas. Se editan cuando cambia una contraseña y queda registrado quién la cambió y quién la vio.',
        body: `La pestaña **Links y accesos** es lo que el equipo abre para entrar a trabajar en la cuenta: los links del cliente (drive, sitio, tableros) y las credenciales de sus cuentas.

## Accesos

Cada acceso tiene cuenta, usuario, contraseña, 2FA y un campo extra — todos opcionales, cargá lo que tengas. **La contraseña y el 2FA se guardan cifrados** y no se muestran: aparecen como puntitos y se revelan de a uno con **ver**, que además deja registrado quién los pidió.

Los ve y los gestiona **cualquier persona del workspace**, no solo el equipo del proyecto (salvo que el proyecto sea privado).

## Cuando cambia una contraseña

Tocá el **lápiz** del acceso y escribí la nueva. Lo importante: **los campos de contraseña y 2FA arrancan vacíos y vacío significa "dejala como está"**. Así podés corregir el usuario o el nombre de la cuenta sin tener que revelar antes la contraseña. Si lo que querés es borrar una contraseña guardada, usá **quitar**.

## Quién cargó qué

Cada acceso muestra abajo **quién lo cargó** y **quién lo editó último**, con la fecha. Los accesos cargados antes de que esto existiera no tienen autor y no lo muestran: no se adivina.

## Historial

Al pie de la tarjeta, **Historial de cambios** muestra qué pasó con cada acceso: quién lo cargó, quién cambió qué campo y cuándo, y quién lo eliminó. La pestaña **Quién vio qué** lista los pedidos de ver una contraseña o un 2FA.

El historial registra **qué campo cambió, nunca el valor**: no hay forma de recuperar desde ahí una contraseña vieja.

## Links

Se agregan con nombre y URL, y se editan con el lápiz del chip. Los links los edita el **equipo del proyecto o un admin**.`,
        tips: [
          'Si una credencial dejó de funcionar, mirá quién la editó último: está en la propia fila, y el detalle en el historial.',
          'Al editar, dejá vacía la contraseña si no la querés cambiar — no hace falta revelarla para tocar los otros campos.',
        ],
        related: ['ficha-proyecto-resumen', 'proyectos-privados'],
      },
      {
        id: 'proyectos-privados',
        title: 'Proyectos privados',
        audience: 'todos',
        module: null,
        summary: 'Un proyecto privado solo muestra su contenido a su equipo y a los admins; el resto del workspace ve únicamente el nombre.',
        body: `Por defecto, cualquier persona del workspace puede ver cualquier proyecto y crear tareas en él. **El equipo es una etiqueta, no una barrera.**

Un proyecto **privado** es la excepción: solo su equipo y los admins ven la ficha completa (tareas, situación, links, accesos, briefs, reuniones, archivos, marketing, contenido y el canal de chat). El resto del workspace ve solo el **nombre** del proyecto, con un candado.

## Cómo se marca

En la ficha → **Ajustes** → "Proyecto privado". Lo puede hacer cualquier integrante del equipo o un admin.

Si alguien que no es del equipo tiene tareas abiertas en el proyecto, no se puede marcar como privado hasta resolverlas (reasignarlas o completarlas).

## Qué cambia

- En **Actividad**, quien no tiene acceso ve "está trabajando en Proyecto X" sin el detalle de la tarea.
- Para crear tareas o @mencionar a alguien en el proyecto hay que ser del equipo.
- Los agentes de IA conectados por MCP respetan las mismas reglas.`,
        related: ['modelo-acceso-proyectos', 'ficha-proyecto-resumen'],
      },
    ],
  },

  // ── Tu día a día ──────────────────────────────────────────────────────────
  {
    id: 'dia-a-dia',
    label: 'Tu día a día',
    icon: '📊',
    articles: [
      {
        id: 'dashboard',
        title: 'Dashboard y foco del día',
        audience: 'todos',
        module: null,
        summary: 'Tu pantalla principal: tareas de hoy, destacadas, completadas y futuras.',
        body: `El Dashboard es donde transcurre tu día. Muestra, en orden:

- **Destacadas: Foco del día** — tus (máx. 3) tareas foco.
- **Tareas de hoy** — el resto de las pendientes y en curso.
- **Completadas** — lo que terminaste.
- **Futuras** — tareas programadas para más adelante (colapsable).

Desde acá iniciás, pausás, completás y bloqueás tareas, y agregás nuevas con el botón "+ Agregar tarea" o el atajo **N**.`,
        related: ['tu-primer-dia', 'tareas-destacadas', 'atajos-de-teclado'],
      },
      {
        id: 'pizarra-notas',
        title: 'Pizarra de notas',
        audience: 'todos',
        module: null,
        summary: 'Notas rápidas personales que viven en tu navegador. Se puede ocultar desde Preferencias.',
        body: `La pizarra de notas es un espacio personal para anotaciones rápidas. Las notas se guardan localmente por usuario (en tu navegador).

Si no la usás, podés ocultarla desde **Preferencias → Personales → Interfaz**. Apagarla no borra las notas: quedan guardadas y reaparecen si la volvés a activar.`,
        params: [
          { name: 'notesBoardEnabled', desc: 'Preferencia personal. Default activada. Controla si se muestra la pizarra.' },
        ],
        related: ['preferencias'],
      },
      {
        id: 'insight-ia-reporte-semanal',
        title: 'Insight diario IA y reporte semanal',
        audience: 'todos',
        module: null,
        summary: 'Un análisis diario de tu trabajo y un email de resumen los viernes. Configurable desde Preferencias.',
        body: `BlissTracker usa IA para ayudarte a trabajar mejor, sin reemplazar tu criterio.

## Insight diario

Una vez por día recibís un insight: un análisis corto de tu jornada con un título, un mensaje, una sugerencia y, si corresponde, una alerta sobre tu rol o sobre tareas mal definidas. Se basa en tus tareas, tu carry-over, las expectativas de tu rol y tu perfil de memoria.

Podés regenerarlo (con un cooldown de 1 hora).

## Reporte semanal por email

Todos los viernes recibís un email con un análisis de tu productividad de la semana.

## Cómo aprovecharlo

- Leelo todos los días.
- Aplicá al menos una sugerencia.
- Prestá atención a las tareas mal definidas y a los patrones repetidos.

Ignorarlo es perder valor del sistema. Si no lo querés, podés apagar todo el sistema de IA desde Preferencias.`,
        tips: ['Si te resulta ruidoso, apagá solo el coaching de tareas y dejá el insight general.'],
        related: ['como-usa-la-ia', 'preferencias', 'notificaciones'],
      },
      {
        id: 'mis-reportes',
        title: 'Reportes',
        audience: 'todos',
        module: null,
        summary: 'Tu actividad y productividad personal. Los admins además tienen los reportes del equipo.',
        body: `**Reportes** muestra tu actividad: tareas completadas, tiempo trabajado y evolución.

**Reportes** es siempre el tuyo, seas admin o no. El del equipo se llama **Horas por proyecto** y está en Administración: muestra las horas registradas por proyecto frente a las contratadas del mes. La vista de Actividad en tiempo real sigue siendo aparte.`,
        related: ['insight-ia-reporte-semanal'],
      },
    ],
  },

  // ── Administración ──────────────────────────────────────────────────────
  {
    id: 'administracion',
    label: 'Administración',
    icon: '⚙️',
    articles: [
      {
        id: 'equipo',
        title: 'Equipo: invitaciones, roles y horarios',
        audience: 'admin',
        module: null,
        summary: 'Sumá gente por invitación, asigná roles de permiso y de equipo, y configurá el horario laboral.',
        body: `Los miembros se agregan **solo por invitación** (no se crean contraseñas desde el panel).

## Invitar

Desde **Admin → Equipo** mandás una invitación por email. Se crea un token válido por 7 días; la persona entra a \`/join?token=...\`, acepta y define su propia contraseña.

## Roles

Cada miembro tiene dos roles independientes:

- **Rol de workspace** — \`owner\`, \`admin\` o \`member\`. Define los permisos (quién administra).
- **Rol de equipo** — el rol funcional (ej. Diseñador). Es una etiqueta; lo configurás como texto que referencia los roles definidos.

## Horario laboral

A cada persona le podés cargar un **horario de entrada y salida** (formato 24h, ej. 09:00 / 18:00). Sirve para el cálculo de puntualidad en RRHH. Es opcional: sin horario, esa persona no genera tardanzas.`,
        params: [
          { name: 'role', desc: 'owner | admin | member (permisos del workspace).' },
          { name: 'teamRole', desc: 'Texto que referencia el nombre de un rol de equipo (ej. DESIGNER).' },
          { name: 'workStartTime / workEndTime', desc: 'Horario laboral "HH:MM" (24h). Opcional. Único para todos los días.' },
        ],
        tips: [
          'Reservá "owner" para quien es dueño de la cuenta; usá "admin" para el resto del equipo de gestión.',
          'Cargá horarios solo si vas a usar el seguimiento de puntualidad.',
        ],
        related: ['roles-ia', 'puntualidad-horarios', 'legajo-configurable'],
      },
      {
        id: 'roles-ia',
        title: 'Roles e IA (expectativas de rol)',
        audience: 'admin',
        module: null,
        summary: 'Definí qué se espera de cada rol: resultados, responsabilidades y tareas recurrentes. La IA lo usa.',
        body: `Desde la pestaña **🎯 Roles IA** del panel de Admin definís las expectativas de cada rol del equipo:

- **Descripción / propósito** del rol.
- **Resultados esperados**.
- **Responsabilidades operativas** (agrupadas por categoría).
- **Tareas recurrentes** con su frecuencia: diaria, semanal, mensual, primera semana, etc.

Esto cumple dos funciones: documenta el rol (visible en Docs → Roles) y **alimenta el insight diario de IA**, que compara lo que hacés contra lo que se espera de tu rol.`,
        tips: ['Cuanto mejor definas el rol, más útiles son las alertas de la IA.'],
        related: ['insight-ia-reporte-semanal', 'como-usa-la-ia'],
      },
      {
        id: 'legajo-configurable',
        title: 'Legajo configurable',
        audience: 'admin',
        module: null,
        summary: 'El formulario de datos personales del equipo es editable: ocultá, renombrá y agregá campos propios.',
        body: `El legajo es el formulario de datos personales de cada integrante. Desde **Admin → 📋 Legajo** lo configurás a medida de tu workspace.

## Dos tipos de campo

- **Campos base (builtin)** — los 14 estándar (teléfono, cumpleaños, dirección, DNI, CUIT, alias, banco, estado civil, hijos, educación, grupo sanguíneo, condiciones médicas, obra social, contacto de emergencia). No se pueden borrar, pero sí ocultar, renombrar, marcar obligatorios y reordenar.
- **Campos propios (custom)** — los que agregás vos (texto, número, fecha, selección, sí/no…).

## Quién completa los datos

Cada persona completa su propio legajo desde **Mi Perfil** (self-service). Un legajo está "completo" cuando todos los campos **obligatorios** están cargados.

Podés apagar toda la sección con \`legajoEnabled\`.`,
        params: [
          { name: 'campo obligatorio', desc: 'Define el cálculo de "legajo completo".' },
          { name: 'tipo de campo custom', desc: 'text | textarea | number | date | select | boolean.' },
          { name: 'legajoEnabled', desc: 'Toggle de la tarjeta/aviso de legajos en RRHH.' },
        ],
        tips: ['Marcá como obligatorios solo los campos que realmente necesitás para operar.'],
        related: ['rrhh-panel', 'equipo'],
      },
      {
        id: 'preferencias',
        title: 'Preferencias (globales y personales)',
        audience: 'admin',
        module: null,
        summary: 'Ajustes del workspace (globales) y tus propios toggles personales, incluyendo los módulos.',
        body: `La página de Preferencias tiene dos vistas para los admins.

## Globales (workspace)

Ajustes que afectan a todo el workspace:

- **Timezone**.
- **Configuración de proyectos** — activar/desactivar globalmente las secciones Links, Situación, Horas y Briefs.
- **Seguimiento de horarios y puntualidad** — enciende o apaga todo el bloque de asistencia de RRHH.
- **Proyecto demo** — borrar el proyecto de onboarding.

## Personales

- **Toggles de IA** — insight diario, memoria de aprendizaje, coaching de tareas, email semanal.
- **Interfaz** — mostrar/ocultar la pizarra de notas.
- **Módulos adicionales** — opt-out de los feature flags que el equipo de BlissTracker habilitó (podés apagar Marketing o EOS para tu workspace aunque estén disponibles).

Los no-admins ven solo la vista personal.`,
        params: [
          { name: 'attendanceTrackingEnabled', desc: 'Toggle global del bloque de asistencia/puntualidad.' },
          { name: 'briefsEnabled / linksEnabled / situationEnabled / hoursEnabled', desc: 'Toggles globales de secciones de proyecto.' },
          { name: 'marketingEnabled / contenidoEnabled', desc: 'Marketing y Contenido prendidos o apagados por proyecto (se tocan en la ficha → Ajustes, no acá).' },
        ],
        related: ['pizarra-notas', 'puntualidad-horarios', 'eos-intro', 'marketing-intro'],
      },
      {
        id: 'empresa-branding',
        title: 'Empresa y branding',
        audience: 'admin',
        module: null,
        summary: 'Datos de tu empresa, logo, banner, colores y tipografías de marca.',
        body: `Desde la configuración del workspace cargás la identidad de tu empresa:

- **Datos** — nombre, descripción, industria, sitio web.
- **Logo y banner** — imágenes (hasta 5 MB).
- **Colores de marca** — paleta con nombre opcional.
- **Tipografías** — con su rol (título, cuerpo, acento).

Estos datos se usan en la app y en los informes de marketing que ven tus clientes.`,
        related: ['marketing-informes'],
      },
      {
        id: 'facturacion',
        title: 'Facturación y plan',
        audience: 'admin',
        module: null,
        summary: 'Trial de 14 días, suscripción por seat vía Stripe y portal de facturación.',
        body: `Cada workspace nuevo arranca con un **trial de 14 días**. Cuando vence sin suscripción, pasa a \`past_due\`.

## Estados del workspace

- \`trialing\` — en período de prueba.
- \`active\` — suscripción al día.
- \`past_due\` — trial vencido o pago fallido.
- \`suspended\` / \`cancelled\`.

## Suscripción

La suscripción es **por seat (asiento) por mes**, gestionada con Stripe. Desde **Facturación** abrís el Checkout para suscribirte o el **Portal** de Stripe para gestionar tu método de pago y facturas.

Las acciones de facturación requieren rol \`admin\` u \`owner\`. Cuando quedan ≤7 días de trial (o el estado es \`past_due\`) aparece un aviso en la barra superior.`,
        tips: ['Suscribite antes de que venza el trial para no perder acceso.'],
        related: ['equipo'],
      },
      {
        id: 'zona-de-peligro',
        title: 'Zona de peligro (borrar workspace)',
        audience: 'admin',
        module: null,
        summary: 'El owner puede programar el borrado del workspace con 48h de gracia. Cualquier admin puede cancelarlo.',
        body: `Desde **Preferencias → Zona de peligro**, el **owner** puede programar la eliminación del workspace. Esto:

- Crea una solicitud con **48 horas de gracia**.
- Envía un email de aviso a todos los admins.
- Puede **cancelarse** por cualquier admin durante esas 48h.

Pasado el plazo, el workspace y todos sus datos se eliminan de forma permanente.`,
        tips: ['Si recibís el aviso por error, cualquier admin puede cancelar la eliminación desde la misma sección.'],
        related: ['facturacion'],
      },
    ],
  },

  // ── RRHH ──────────────────────────────────────────────────────────────────
  {
    id: 'rrhh',
    label: 'RRHH',
    icon: '👥',
    articles: [
      {
        id: 'rrhh-panel',
        title: 'Panel de RRHH',
        audience: 'admin',
        module: null,
        summary: 'Solicitudes para resolver, personas, ausencias, asistencia y productividad del equipo.',
        body: `El panel de RRHH (\`/admin/rrhh\`) está organizado por tarea.

## Hoy

Lo que necesita tu decisión: una sola cola **Para resolver** con las licencias y los pedidos de horas libres / días home pendientes, ordenados por cuándo empiezan. Cada pedido muestra el saldo que le queda a la persona y si coincide con la licencia de alguien más. **Aprobar** es un click; **Rechazar** pide un motivo, que le llega a la persona. Debajo: avisos del día (quién no ingresó, tardanzas, legajos incompletos), quién está fuera del equipo, cumpleaños y aniversarios, e indicadores (puntualidad, ingreso promedio, antigüedad…) con su evolución mensual.

## Personas

Legajo por persona: hora promedio de ingreso, puntualidad vs horario esperado, proyectos, saldo de vacaciones, licencias tomadas y datos personales.

## Ausencias

Tres vistas:

- **Calendario**: el mes entero, una fila por persona, con los días de licencia, días home y horas libres pintados (lo pendiente en un tono más claro). Sirve para ver de un vistazo quién falta cuándo antes de aprobar algo.
- **Solicitudes**: licencias y beneficios en una sola lista, filtrable por tipo y por persona. Lo pendiente se aprueba o rechaza ahí mismo; abajo quedan las próximas y en curso, y el historial.
- **Saldos**: vacaciones, horas libres y días home de cada persona, con **Ajustar** en cada saldo, el total del equipo y la regla de acumulación automática vigente.

## Asistencia

Historial de ingresos con filtro por rango de fechas y por persona, con badge de tardanza por persona y por día. Cada ingreso se puede corregir o eliminar en el lugar.`,
        related: ['vacaciones', 'puntualidad-horarios', 'legajo-configurable'],
      },
      {
        id: 'vacaciones',
        title: 'Vacaciones y licencias',
        audience: 'todos',
        module: null,
        summary: 'El equipo solicita licencias, el admin aprueba o rechaza. Saldo de días ajustable.',
        body: `El sistema de licencias cubre varios tipos: vacaciones, estudio, maternidad, paternidad, enfermedad, duelo, mudanza y otros.

## Flujo

1. El integrante **crea una solicitud** (debe ser con al menos **48 horas de anticipación**).
2. El admin la **aprueba o rechaza**.
3. Ambas partes reciben notificación y email.

## Saldo

El admin puede ajustar manualmente el saldo de días de vacaciones de cada persona, y queda registrado el historial de ajustes.`,
        params: [
          { name: 'tipo', desc: 'vacaciones | estudio | maternidad | paternidad | enfermedad | duelo | mudanza | otro.' },
          { name: 'anticipación', desc: 'La fecha de inicio debe ser ≥ 48h en el futuro.' },
          { name: 'estado', desc: 'pending | approved | rejected.' },
        ],
        related: ['rrhh-panel'],
      },
      {
        id: 'puntualidad-horarios',
        title: 'Puntualidad y horarios',
        audience: 'admin',
        module: null,
        summary: 'Tardanza = primer login del día posterior al horario de entrada. Sin tolerancia. Se calcula al vuelo.',
        body: `Si cargaste el **horario laboral** de las personas (en Admin → Equipo), BlissTracker calcula la puntualidad.

## Cómo se define una tardanza

La **tardanza** es cuando el **primer login del día** (la llegada) es posterior al horario de entrada configurado. Los logins siguientes del mismo día no cuentan.

- **Sin tolerancia**: un login 09:01 con horario 09:00 cuenta como +1 minuto tarde.
- Es **determinístico** y se recalcula en cada consulta (no se guarda).
- Las personas **sin horario** configurado no muestran tardanzas y no entran en el promedio.

## Dónde se ve

En el legajo (puntualidad por persona), en la pestaña Ingresos (badge por día) y en el MiniDashboard (puntualidad del equipo + tardanzas de hoy).

Todo el bloque se puede apagar con el toggle **Seguimiento de horarios** en Preferencias → Globales.`,
        params: [
          { name: 'expectedStart', desc: 'Horario de entrada (workStartTime) contra el que se mide.' },
          { name: 'attendanceTrackingEnabled', desc: 'Si está OFF, no se calcula puntualidad en ningún lado.' },
        ],
        tips: ['Si tenés freelancers o gente en otra franja horaria, dejalos sin horario para que no figuren como tarde.'],
        related: ['equipo', 'preferencias', 'rrhh-panel'],
      },
    ],
  },

  // ── EOS ─────────────────────────────────────────────────────────────────
  {
    id: 'eos',
    label: 'EOS',
    icon: '🎯',
    articles: [
      {
        id: 'eos-intro',
        title: 'Qué es EOS y cómo activarlo',
        audience: 'admin',
        module: 'eos',
        summary: 'El sistema de gestión empresarial de Traction (Gino Wickman), con sus 6 componentes.',
        body: `El módulo **EOS** implementa el *Entrepreneurial Operating System* del libro *Traction* de Gino Wickman: un sistema para alinear la visión, las personas y la ejecución de la empresa.

## Activarlo

EOS es un **módulo opcional**. El equipo de BlissTracker lo habilita para tu workspace; luego aparece en \`/admin/eos\`. Si no lo ves, pedí que te activen el módulo EOS.

## Los 6 componentes (+ evaluación)

1. **Visión** — valores, misión, BHAG, estrategia y metas.
2. **Personas** — People Analyzer (GWC) y organigrama de responsabilidades.
3. **Datos** — Scorecard semanal de métricas.
4. **Asuntos** — Issues a resolver (IDS).
5. **Procesos** — documentación de los procesos del negocio.
6. **Tracción** — Rocks trimestrales y reuniones L10 semanales.

Más una **Evaluación organizacional** periódica con análisis de IA.

El acceso a EOS requiere rol admin.`,
        tips: ['Si recién empezás con EOS, arrancá por Visión y después Tracción (Rocks).'],
        related: ['eos-componentes', 'preferencias'],
      },
      {
        id: 'eos-componentes',
        title: 'Los 6 componentes en detalle',
        audience: 'admin',
        module: 'eos',
        summary: 'Visión, Personas, Datos, Asuntos, Procesos, Tracción y la Evaluación, qué hace cada uno.',
        body: `## Visión

Los datos estratégicos del workspace (valores centrales, foco, misión, BHAG de 10 años, estrategia de marketing, metas a 1 y 3 años). Un toggle muestra el VTO (Vision/Traction Organizer) en el formato del libro.

## Personas

- **People Analyzer** — calificás a cada persona en GWC (Gets it, Wants it, Capacity): ¿entiende, quiere y puede su rol?
- **Accountability Chart** — el organigrama de responsabilidades (jerárquico).
- **Strikes** — registro de llamados de atención.

## Datos

El **Scorecard** semanal: métricas numéricas con su responsable y objetivo, semana a semana (períodos por semana ISO).

La métrica que ya no usás se **archiva** desde el Histórico: sale de la vista con su historial guardado y se restaura desde *Archivadas*. Eliminarla borra también sus datos.

## Asuntos

Issues con el método **IDS** (Identify–Discuss–Solve). Pueden ser semanales o trimestrales, con prioridad alta/media/baja y estado abierto/resuelto.

## Procesos

Documentación de los procesos del negocio con pasos ordenados. Cada proceso tiene un **rol responsable**. Estos procesos aparecen también en Docs → Procesos.

## Tracción

- **Rocks** — las prioridades del trimestre (\`YYYY-Q1..Q4\`).
- **Reuniones L10** — la reunión semanal de nivel 10, con sus To-Dos.

## Evaluación

18 preguntas (6 componentes × 3) que cada admin califica 1–5. Genera un resultado grupal promediado con análisis de Claude.`,
        related: ['eos-intro'],
      },
    ],
  },

  // ── Marketing ─────────────────────────────────────────────────────────────
  {
    id: 'marketing',
    label: 'Marketing',
    icon: '📈',
    articles: [
      {
        id: 'marketing-intro',
        title: 'Introducción a Marketing y conexiones',
        audience: 'admin',
        module: 'marketing',
        summary: 'Métricas reales de GA4, SEO, redes y Ads por proyecto. Cómo conectar las integraciones.',
        body: `El módulo **Marketing** trae a un solo lugar las métricas reales de cada proyecto: web (GA4 y PageSpeed), SEO (Search Console, keywords, Domain Rating), redes sociales (Instagram, TikTok, LinkedIn), publicidad (Meta Ads, Google Ads), análisis GEO (visibilidad en buscadores de IA) y un Health Score que lo unifica.

## Activarlo

Es un **módulo opcional** que habilita el equipo de BlissTracker. Aparece en \`/marketing\`.

## Requisito previo

Cargá el **sitio web** del proyecto en su pestaña Info: sin él no funcionan GEO, SEO ni PageSpeed.

## Conectar integraciones

Cada fuente se conecta por proyecto, normalmente con OAuth (Google, Meta, TikTok, LinkedIn). Algunas admiten token manual. Si un token expira, la integración queda marcada como "expirada" y la UI te pide reconectar (sin desloguearte).

## Las pestañas

GEO · Web · SEO · Keywords · Canibalización · Instagram · TikTok · LinkedIn · Competidores · Meta Ads · Google Ads · Salud · Informes.`,
        tips: [
          'Conectá primero GA4 y Search Console: son la base del resto.',
          'Si una pestaña dice que el token expiró, reconectá la integración desde ahí mismo.',
        ],
        related: ['marketing-informes', 'marketing-objetivos', 'ficha-proyecto'],
      },
      {
        id: 'marketing-informes',
        title: 'Informes mensuales y link público',
        audience: 'admin',
        module: 'marketing',
        summary: 'Generá un informe mensual por proyecto eligiendo qué secciones incluir, y compartilo por un link público.',
        body: `Los **informes mensuales** consolidan las métricas del proyecto en un documento presentable para el cliente.

## Generación a demanda

El informe **no** se arma solo al entrar: lo generás vos. En el modal "Generar informe" elegís **qué secciones incluir** (las que no elegís ni se consultan ni viajan al link público). El sistema te avisa si alguna integración está caída antes de generar.

Para regenerar volvés a elegir secciones; eso limpia el análisis y los datos cacheados y rearma solo lo elegido.

## Comparar con meses anteriores

Cada tarjeta del informe (Analytics, Search Console, cada red social, Meta Ads y Google Ads) trae un bloque **"Últimos 6 meses"** con un gráfico de barras (volúmenes) o de línea (tasas y posición). Debajo de cada mes, una flecha muestra la variación contra el mes anterior, y el mes del informe aparece resaltado con el color de tu marca. El cliente elige qué métrica ver con los chips; en el PDF sale la primera. En las redes se grafican los **seguidores nuevos** de cada mes, no el total. Los meses sin datos aparecen como "s/d", y si el período termina antes de fin de mes, la última barra se marca como parcial. El historial se arma en cada carga con los datos guardados de cada mes, así que también lo muestran los informes ya publicados, sin regenerarlos.

## Link público

Cada informe tiene un **link público** (\`/report/:token\`) que el cliente abre sin login. Ese link da acceso a **todos los informes generados** del proyecto (puede navegar entre meses), así que tené presente esa implicación de privacidad. El preview en WhatsApp/redes (Open Graph) muestra el banner del informe.

## Banner

Podés subirle un banner de portada a cada informe (hasta 5 MB).`,
        params: [
          { name: 'enabledSections', desc: 'Las secciones a incluir. Null = informe aún no generado.' },
        ],
        tips: ['Incluí solo las secciones con datos reales del mes: un informe corto y sólido vale más que uno lleno de vacíos.'],
        related: ['marketing-intro', 'marketing-objetivos', 'empresa-branding'],
      },
      {
        id: 'marketing-objetivos',
        title: 'Objetivos de marketing',
        audience: 'admin',
        module: 'marketing',
        summary: 'Objetivos medibles por proyecto que se comparan automáticamente contra los datos reales.',
        body: `Los **objetivos de marketing** son metas estructuradas y persistentes por proyecto. Se mantienen mes a mes hasta que las edites o borres, y BlissTracker calcula su cumplimiento **automáticamente** contra los datos reales.

## Cómo se arman

Cada objetivo se define en cascada: **categoría → métrica → periodicidad → parámetros → target**.

- **Categorías**: web, seo, rrss, ads.
- **Métricas**: leads/visitas/performance (web), posicionamiento (seo), seguidores/interacción/competidores (rrss), inversión/clicks/ctr (ads).
- **Periodicidad**: mensual, trimestral o anual (períodos calendario).

## Cómo se calcula

- Las métricas de **flujo** (visitas, leads, seguidores nuevos…) **acumulan** los meses del período.
- Las métricas de **stock** (performance, posición SEO, CTR) toman el **último valor** del período.
- La posición SEO usa dirección "menos es mejor".

Cada objetivo muestra su progreso con barra, etiqueta de período y un estado (cumplido, parcial, no cumplido, informativo, sin datos…). Los objetivos no se cachean: si editás el target, se refleja al instante. Aparecen en el informe (resultados, no el editor) si incluís la sección Objetivos.`,
        params: [
          { name: 'category', desc: 'web | seo | rrss | ads.' },
          { name: 'periodicity', desc: 'monthly | quarterly | annual (períodos calendario).' },
          { name: 'target', desc: 'El valor objetivo a alcanzar.' },
        ],
        tips: ['Definí pocos objetivos por proyecto pero claros: el cliente entiende mejor 3 metas que 10.'],
        related: ['marketing-informes', 'marketing-intro'],
      },
      {
        id: 'marketing-avanzado',
        title: 'GEO, Salud, SEO, Keywords, RRSS y Ads',
        audience: 'admin',
        module: 'marketing',
        summary: 'Resumen de las pestañas avanzadas de Marketing (en expansión).',
        body: `Resumen breve de las pestañas avanzadas. *(Este artículo se irá ampliando.)*

## GEO

Análisis de visibilidad en buscadores de IA (ChatGPT, Perplexity, Gemini…). Da un score 0–100, detecta señales negativas y permite generar un \`llms.txt\` y Schema.org sugerido.

## Salud (Health Score)

Combina GEO, keywords, GA4 y PageSpeed en un único score de salud del proyecto.

## SEO

Datos de Google Search Console (impresiones, clicks, posición), **Domain Rating** de Ahrefs y snapshots mensuales.

## Keywords

Seguimiento de posiciones por keyword, heatmap, sugerencias y snapshots SERP (posición, features, competidores, "People Also Ask").

## Canibalización

Detecta páginas del mismo sitio que compiten por la misma keyword.

Cuando arreglás uno (301, canonical, noindex o diferenciando el contenido), marcalo como **resuelto** con la fecha real del cambio: sale de la lista sin tener que esperar un análisis nuevo. Ojo con algo que confunde: el análisis mira hasta 180 días hacia atrás, así que el conflicto va a seguir apareciendo en los datos un tiempo después del arreglo — eso es normal. Solo vuelve a la lista (marcado "Volvió") si Search Console muestra que las URLs compitieron de nuevo **después** de esa fecha.

## Redes sociales

Instagram, TikTok y LinkedIn: seguidores, engagement, mejores posts del mes y snapshots mensuales. Instagram puede conectarse por scraping (solo cuentas públicas). También hay seguimiento de **competidores**.

## Ads

Meta Ads y Google Ads: inversión, impresiones, clicks, CTR y conversiones, con snapshots mensuales.`,
        related: ['marketing-intro', 'marketing-informes'],
      },
      {
        id: 'marketing-inventario-blog',
        title: 'Inventario del blog',
        audience: 'todos',
        module: 'marketing',
        summary: 'Las notas publicadas con sus clics, impresiones y posición de Search Console, sus alertas y la importación inicial desde el sitio.',
        body: `Está en **Marketing → GEO / SEO → Contenido SEO → Inventario del blog**, junto al Content Brief y el Content Gap. Cada nota del blog es una pieza de Contenido; pasa a ser una **nota medible** en el momento en que le cargás su **URL publicada**. Desde ahí, el inventario te dice cómo le está yendo a cada nota — y eso es lo que permite decidir qué actualizar antes de escribir algo nuevo.

## Qué le cargás a cada nota

Hacé clic en una nota y se abre su **ficha SEO**, ahí mismo en Marketing:

- **URL publicada** — es la que habilita todo lo demás. Sin ella la nota no entra al inventario.
- **Idioma** (español, inglés o portugués) y **keyword principal** + **secundarias**.
- **Traducciones** — la misma nota en otro idioma. Vinculadas, las ves juntas desde cualquiera de las tres.

El resto de la pieza (título, estado, copy, aprobación del cliente) se maneja en Contenido; si tenés acceso, la ficha te lleva con **Abrir en Contenido**.

## Sumar una nota nueva

Una nota se produce y se aprueba en Contenido como cualquier pieza. Cuando se publica, en el inventario usá **Agregar nota**: buscás la pieza por título y le cargás la URL.

## Qué te muestra

Para cada nota, los **últimos 28 días** de Search Console (clics, impresiones, CTR y posición media) y la **variación** contra los 28 anteriores, más sus **5 consultas principales**. Podés filtrar por idioma, estado o tendencia, y ordenar por clics, impresiones o posición.

## Las alertas

- **Pierde tráfico** — se le cayeron los clics (si venía de 10 o más) o, en una nota que casi no recibe clics, las impresiones (si venía de 30 o más). Si las impresiones subieron y los clics no bajaron, nunca sale.
- **Bajó la posición** — informativa. La posición media empeoró 3 puestos o más sin que se perdieran clics ni impresiones. Suele pasar cuando la nota empieza a aparecer en más consultas, algunas en puestos bajos: el promedio empeora aunque la nota crezca.
- **CTR bajo** — tiene muchas impresiones y poco clic para la posición en la que está. Antes de reescribirle el título y la meta descripción, fijate si la consulta es **navegacional**: el nombre de un lugar o de la marca («cerro de la gloria»), que Google resuelve con Maps o el panel de conocimiento y casi nadie hace clic en un blog. Si la mayoría de las consultas de la nota son así, la alerta lo dice, espera un CTR mucho más bajo y nunca es crítica.
- **No aplica** — en la ficha de la nota podés marcar una alerta de pérdida de tráfico, posición o CTR como "No aplica". Deja de mostrarse y de contar para "con alertas", también después de cada actualización. La ves en "Ver ignoradas" y la podés restaurar. Ojo: queda oculta aunque más adelante vuelva más grave, así que revisá las ignoradas de vez en cuando.
- **Keyword ya asignada a otra nota** — dos notas apuntando a lo mismo. Es el aviso temprano de canibalización; el diagnóstico y el arreglo están en Marketing → GEO/SEO → Canibalización, y lo que marques resuelto ahí deja de avisarte acá.

## Si el blog ya está publicado, no lo cargues a mano

**Importar del sitio** trae las entradas que ya existen y crea una nota por cada una, con su URL, título, fecha e idioma. Lee la API de WordPress (lo mejor si el sitio es WordPress: trae los títulos y las fechas reales) o el sitemap (sirve con cualquier CMS). Siempre te muestra primero qué va a crear, y correrlo de nuevo más adelante sólo trae lo nuevo: lo que ya está cargado no se duplica.

## Requiere Search Console

El inventario lista las notas igual, pero para medirlas el proyecto necesita **Google Search Console** conectado (ficha del proyecto → Ajustes). Los datos se actualizan solos una vez por día; el botón **Actualizar** los vuelve a pedir en el momento.`,
        tips: [
          'Antes de proponer una nota nueva, buscá la keyword en el inventario: si ya hay una nota para eso, suele rendir más actualizarla que escribir otra que le compita.',
          'Search Console publica con 2 o 3 días de atraso: el período que ves termina unos días antes de hoy, a propósito.',
          'El filtro de URL es opcional y conviene dejarlo vacío salvo que el sitio publique las notas bajo una ruta propia: muchos las publican en la raíz. Desde el sitemap sí suele hacer falta, porque trae también las páginas del sitio.',
        ],
        related: ['marketing-avanzado', 'contenido-intro'],
      },
      {
        id: 'marketing-mailing',
        title: 'Mailing: campañas de email del cliente',
        audience: 'todos',
        module: 'marketing',
        summary: 'Mandar campañas de email desde la cuenta de Resend, Amazon SES o SMTP del cliente: configuración, plan de Resend, bases, campañas, ritmo de envío y métricas.',
        body: `Está en **Marketing → Mailing** (si tu workspace lo tiene habilitado). Cada proyecto tiene su propio remitente, sus bases de contactos, sus campañas y sus métricas. Los mails salen **desde la cuenta del cliente**, nunca desde BlissTracker: la reputación del dominio y el costo del envío quedan de su lado.

## Configuración

En **Mailing → Configuración**:

- **Proveedor** — **Resend** (recomendado: los rebotes y las quejas de spam llegan solos), **Amazon SES** (el más barato a volumen; los rebotes se conectan por SNS siguiendo los pasos de la pantalla) o **SMTP** (Google Workspace o el hosting del cliente, sin aviso de rebotes).
- **Remitente** — nombre y email. El dominio tiene que estar verificado en el proveedor.
- **Dirección postal** — obligatoria: va al pie de cada mail junto al link de baja (la exigen las leyes anti-spam y Gmail).
- **Guardar y verificar** — revisa la credencial y el dominio, y en Resend crea solo el webhook de rebotes. Hasta que la configuración esté verificada podés armar campañas y mandar pruebas, pero no lanzarlas.

## El plan de la cuenta de Resend

Con Resend, al verificar se lee el **plan de la cuenta del cliente** y aparece la tarjeta **Plan de Resend**: si es **gratuito** o **pago**, cuántos mails lleva usados en el mes (y, en el gratuito, en el día) y cuándo se renueva el cupo.

- **Plan gratuito:** 3.000 mails por mes y **100 por día**. El envío respeta ese tope de 100 aunque el configurado sea mayor, y te avisa al verificar.
- **Plan pago:** sin tope diario. El cupo mensual depende del plan (por ejemplo, 50.000 en Pro).
- El consumo cuenta **todo lo que manda la cuenta**, no solo las campañas: si el cliente usa la misma cuenta para los mails de su web, eso también gasta cupo.
- Para leer el plan, la API key tiene que ser de **acceso completo**. Con una de solo envío el mailing funciona igual, pero sin conocer los topes de antemano (y el webhook de rebotes se crea a mano).
- Si el cupo se agota igual, **no se pierde ningún mail**: lo que falta queda en cola y sale solo cuando se renueva (al día siguiente o el 1° del mes).

## Ritmo de envío

- **Tope por día** y **horario** (en la hora del workspace). Lo que no entra hoy sale mañana; al lanzar te dice qué día termina.
- **Calentamiento del dominio** — para un dominio que nunca mandó volumen: el primer día salen como mucho 50 mails y el tope crece 50% por día (50, 75, 113, 169…) hasta llegar al configurado. Los proveedores de correo desconfían de un dominio que de golpe manda miles.

## Contactos y bases

Un contacto es único por proyecto: aunque esté en varias bases, recibe **un solo mail** por campaña. La baja es "no me escribas más de este cliente", no "sacame de esta lista".

- **Importar CSV** — elegís qué columna es el email, el nombre, el apellido o una variable propia. Hay que declarar que los contactos dieron su consentimiento.
- **Importar desde Ventas** — trae los contactos del CRM con email, filtrando por estado u origen del lead (necesitás acceso a Ventas). "Volver a sincronizar" suma los nuevos.
- **Formulario de suscripción** — cada base puede tener un formulario para pegar en la web del cliente, con **doble opt-in**: el contacto confirma por mail antes de empezar a recibir campañas.
- A quien se dio de baja o marcó spam **nunca se lo vuelve a suscribir** desde una importación. Mejor darlo de baja que borrarlo: si lo borrás, una importación posterior lo vuelve a sumar.

## Campañas

- **Contenido por bloques** — título, texto, imagen, botón, separador y espacio. El pie con la baja se agrega siempre.
- **Variables** — \`{{nombre}}\`, \`{{apellido}}\`, \`{{email}}\`, \`{{campo.x}}\` y un valor por defecto con \`{{nombre|amigo}}\`.
- **Bases** — elegís cuáles incluir y cuáles excluir. La audiencia se calcula al momento de salir.
- **Prueba** — hasta 5 direcciones, con datos de ejemplo. No consume el tope.
- **Test A/B de asunto** — una parte de la audiencia recibe el asunto A, otra el B, y después de unas horas el resto recibe el que tuvo más clics.
- **Lanzar** ahora o programada; se puede **pausar, reanudar o cancelar**. Una campaña lanzada no se edita: se duplica. Al lanzar, si la campaña supera lo que le queda a la cuenta de Resend en el mes, te avisa.
- **Reenviar a quienes no abrieron** — arma un borrador nuevo para los que no abrieron la original. Conviene cambiarle el asunto.

## Métricas

Entregados, aperturas, clics (también por link), bajas, rebotes y quienes lo marcaron como spam. Las **aperturas son estimadas** (Apple Mail abre todo solo y otros bloquean las imágenes): el dato confiable son los **clics**. Los rebotes definitivos y las quejas sacan al contacto de la base solos, porque volver a escribirles es lo que más castiga la reputación del dominio.

Las campañas del mes también aparecen en el **informe mensual** del cliente, en la sección Email marketing.`,
        tips: [
          'Antes de lanzar, mandate una prueba y revisala en el celular: la mayoría de los mails se abren ahí.',
          'Con un dominio nuevo, prendé el calentamiento y empezá por la base más comprometida (los que más abren y hacen clic).',
          'Si la cuenta de Resend del cliente es gratuita y la base tiene miles de contactos, la campaña va a tardar días (100 por día): conviene que el cliente pase a un plan pago antes de lanzar.',
        ],
        related: ['marketing-intro', 'marketing-informes'],
      },
    ],
  },

  // ── IA y notificaciones ────────────────────────────────────────────────────
  {
    id: 'ia-notificaciones',
    label: 'IA y notificaciones',
    icon: '🤖',
    articles: [
      {
        id: 'como-usa-la-ia',
        title: 'Cómo usa BlissTracker la IA',
        audience: 'todos',
        module: null,
        summary: 'Insight diario, memoria de aprendizaje, reporte semanal y el presupuesto mensual de tokens.',
        body: `BlissTracker usa modelos de Claude para asistirte, siempre como apoyo y nunca de forma intrusiva.

## Dónde aparece

- **Insight diario** — análisis corto de tu jornada.
- **Memoria de aprendizaje** — un perfil semanal que recuerda tus tendencias, fortalezas y áreas de atención, y que hace los insights más precisos con el tiempo.
- **Reporte semanal** — email de productividad los viernes.
- **Marketing** — análisis de métricas, GEO, SEO y generación de informes.

## Controlar la IA

Desde **Preferencias → Personales** prendés/apagás: insight diario (toggle maestro), memoria, coaching de tareas y email semanal. La memoria y el coaching dependen del toggle maestro.

## Presupuesto de tokens

Cada workspace tiene un **presupuesto mensual de tokens** de IA. Cuando se acerca al límite aparecen avisos (90% / 95%) y, si se supera, las funciones de IA se pausan hasta el mes siguiente. El equipo de BlissTracker puede ajustar el límite por workspace.`,
        params: [
          { name: 'dailyInsightEnabled', desc: 'Toggle maestro del sistema de IA. Apagar baja también memoria y coaching.' },
          { name: 'monthlyTokenLimit', desc: 'Presupuesto mensual de tokens del workspace. 0 = ilimitado.' },
        ],
        related: ['insight-ia-reporte-semanal', 'preferencias'],
      },
      {
        id: 'notificaciones',
        title: 'Notificaciones',
        audience: 'todos',
        module: null,
        summary: 'Campanita con filtros por tipo: comentarios, menciones, bloqueos, tareas completadas, vacaciones, respuestas del cliente…',
        body: `La campanita agrupa tus notificaciones por tipo. Los tipos incluyen: tarea completada, tarea bloqueada, agregado a un proyecto, comentario en tarea, mención (@), solicitudes/revisiones de vacaciones y, si usás el módulo Contenido, las **respuestas del cliente** (aprobó o pidió cambios en una pieza).

## Lectura por tipo

El panel marca como leído **solo el tipo que estás viendo**, no todo. Cada ícono lleva un badge con la cantidad sin leer de ese tipo, así sabés qué te falta revisar.

Cada notificación es un link que abre directamente la tarea, el comentario o la pieza de contenido relacionada.`,
        related: ['comentarios-menciones', 'vacaciones', 'contenido-aprobacion'],
      },
    ],
  },

  // ── Contenido ─────────────────────────────────────────────────────────────
  {
    id: 'contenido',
    label: 'Contenido',
    icon: '📅',
    articles: [
      {
        id: 'contenido-intro',
        title: 'Qué es el calendario de Contenido',
        audience: 'todos',
        module: 'contenido',
        summary: 'Un Airtable para coordinar piezas de RRSS: calendario, tabla y kanban, con imágenes y video.',
        body: `El módulo **Contenido** es el lugar donde community managers, diseñadores y ejecutivos de cuenta coordinan qué se publica, quién lo hace y en qué etapa está — sin salir de BlissTracker.

## Activarlo

Es un **módulo opcional** que habilita el equipo de BlissTracker. Aparece en \`/contenido\`, y también como un botón 📅 en la cabecera de cada proyecto.

## Las tres vistas

- **Calendario** — las piezas agrupadas por fecha de publicación, mes a mes.
- **Tabla** — estilo Airtable: edición directa de cada campo (fecha, estado, tipo, redes, responsable) sin abrir nada.
- **Kanban** — arrastrá una pieza entre columnas para cambiar su estado.

Las tres muestran las mismas piezas del mes; elegí la que te resulte más cómoda según lo que estés haciendo. Cómo le va a cada nota del blog ya publicada (Search Console, keywords, alertas) se mira en Marketing → GEO / SEO → Contenido SEO → **Inventario del blog**.

## El camino de una pieza

Idea → En producción → Revisión interna → Esperando aprobación → (Aprobado o Cambios pedidos) → Programado → Publicado. Los estados son fijos, así que todo el equipo habla el mismo idioma sobre en qué está cada pieza.

## Imágenes y video

Cada pieza admite varios archivos: imágenes (hasta 15 MB) y video (hasta 150 MB). Se suben con una barra de progreso real y quedan disponibles apenas termina la subida.

## Enviar al dashboard

Desde el detalle de una pieza podés crearle una tarea a su responsable con un clic. Cuando esa tarea se completa, la pieza avanza sola al siguiente estado.`,
        tips: [
          'Usá la Tabla para cargar varias piezas rápido, y el Kanban para ver de un vistazo qué está trabado.',
          'Escribí el copy y cargá los archivos antes de mandar a "Esperando aprobación": una vez ahí, el próximo paso es pedirle al cliente que la revise.',
        ],
        related: ['contenido-aprobacion', 'ficha-proyecto'],
      },
      {
        id: 'contenido-aprobacion',
        title: 'Aprobación del cliente',
        audience: 'admin',
        module: 'contenido',
        summary: 'El cliente aprueba o pide cambios en cada pieza desde su propio portal, con un código por email.',
        body: `Cuando una pieza está lista, el cliente la aprueba (o pide cambios) sin necesitar usuario ni contraseña en BlissTracker.

## 1. Configurar el portal

En la ficha del proyecto → pestaña **Portal del cliente**: creá el portal, prendé **Piezas y aprobación** en "Qué ve el cliente" y agregá al menos un contacto en "Quién entra" (email + nombre). Podés agregar varios, y elegir con **Aprueba contenido** cuáles deciden y cuáles solo miran.

## 2. Pedir aprobación

Mové la pieza a **"Esperando aprobación"** (en la Tabla, el Kanban o el detalle) y apretá el botón **"📨 Pedir aprobación"** en \`/contenido\`. Se les manda un email a los contactos que pueden aprobar, con un link al portal.

## 3. Lo que ve y hace el cliente

El cliente entra al link del portal, pone su email y recibe un código de 6 dígitos por mail (sin contraseña). Adentro, en el tab **Contenido**, ve solo las piezas que están en revisión o ya resueltas — nunca las ideas ni los borradores internos. Por cada una puede:

- **✅ Aprobar** — con un comentario opcional.
- **✏️ Pedir cambios** — con un comentario **obligatorio**, para que el equipo sepa qué corregir.

También puede dejar mensajes sueltos en el hilo de cada pieza, para ida y vuelta con el equipo.

## 4. Lo que ve el equipo

Apenas el cliente decide, llega una **notificación** en la campanita (filtro 🤝 "Respuestas del cliente") y un **email** al equipo del proyecto. El estado de la pieza cambia solo, en vivo, sin recargar la página.`,
        params: [
          { name: 'Aprueba contenido', desc: 'Si un contacto no lo tiene activado, puede ver el portal pero no aprobar ni pedir cambios.' },
        ],
        tips: [
          'Si el cliente no recibe el email, revisá que su dirección esté cargada como contacto activo — el sistema nunca confirma si un email está o no en la lista, por privacidad.',
          'Desactivar un contacto le corta el acceso al instante, aunque haya iniciado sesión hace poco.',
        ],
        related: ['contenido-intro', 'notificaciones'],
      },
    ],
  },
  // ── Equipo y comunicación ─────────────────────────────────────────────────
  {
    id: 'comunicacion',
    label: 'Chat y calendario',
    icon: '💬',
    articles: [
      {
        id: 'chat',
        title: 'Chat interno',
        audience: 'todos',
        module: null,
        summary: 'Un chat flotante con #general, un canal por proyecto y canales propios, con menciones, respuestas, reacciones y mensajes fijados.',
        body: `El chat no es una página: es el **ícono flotante** abajo a la derecha. Se abre como panel sin salir de lo que estás haciendo.

## Canales

- **#general** — uno por workspace.
- **Un canal por proyecto** — se crea solo con cada proyecto y lo sigue (si el proyecto se archiva, el canal también).
- **Canales propios** — los crean los admins.

Cualquier persona del workspace participa en cualquier canal, salvo los **privados** (candado): esos los ven solo los admins, o el equipo del proyecto si el proyecto es privado.

## Menciones

- \`@nombre\` avisa a una persona.
- \`@equipo\` avisa solo al equipo del proyecto del canal.
- \`@everyone\` avisa a todos los que ven el canal.
- **Responder** a un mensaje cuenta como mencionar a su autor.

También podés reaccionar con emoji, fijar mensajes importantes (cualquiera puede) y mandar GIFs.`,
        tips: [
          'Usá el canal del proyecto para todo lo que es de esa cuenta: queda el historial en un solo lugar.',
          'Los canales con menciones sin leer suben arriba en el selector.',
        ],
        related: ['notificaciones', 'proyectos-privados'],
      },
      {
        id: 'calendario',
        title: 'Calendario y reuniones agendadas',
        audience: 'todos',
        module: 'calendario',
        summary: 'Disponibilidad del equipo, tareas con horario y reuniones con invitación, sincronizable con Google Calendar.',
        body: `En **/calendario** ves la disponibilidad del equipo en tres vistas: **Mi semana**, **Equipo** y **Mes**.

## Qué bloquea una franja

- Tu **horario laboral** (lo carga el admin en Equipo).
- **Tareas con hora**: al crear una tarea podés darle hora y duración opcionales.
- **Reuniones agendadas**.

## Reuniones

Al crear una reunión elegís proyecto (obligatorio), fecha, hora, duración, invitados, link de Meet y notas. Cada invitado **acepta o rechaza**. Al aceptar, la reunión aparece como **tarea en su dashboard** para ese día y horario. Si la reunión es recurrente, aceptar acepta toda la serie.

Iniciar esa tarea arranca la reunión real del proyecto para todos los participantes y te lleva directo a sus notas.

## Google Calendar

Desde el calendario podés conectar tu cuenta de Google para que tus reuniones de BlissTracker aparezcan también allá.`,
        related: ['ficha-proyecto-resumen', 'puntualidad-horarios'],
      },
    ],
  },

  // ── Ventas y Finanzas ─────────────────────────────────────────────────────
  {
    id: 'ventas-finanzas',
    label: 'Ventas y Finanzas',
    icon: '💼',
    articles: [
      {
        id: 'ventas-crm',
        title: 'Ventas (CRM)',
        audience: 'todos',
        module: 'ventas',
        summary: 'Empresas, contactos y leads con pipeline, próximas acciones, investigación con IA y propuestas comerciales.',
        body: `El módulo **Ventas** es el CRM de la agencia. Acceden los admins y los roles que se habiliten desde Preferencias → Módulos.

## Las piezas

- **Empresa** y sus **contactos**.
- **Lead** — la oportunidad: empresa + contacto principal + responsable comercial.
- **Timeline** — notas manuales y eventos automáticos (cambios de estado, de responsable, propuestas…).

## Pipeline

\`prospecto → contactado → reunión → propuesta → ganado / perdido\`. Marcar un lead como **perdido** pide el motivo. Un lead se puede **archivar** para sacarlo del pipeline sin borrarlo.

## Próximas acciones

Cada lead puede tener varias. Si una acción tiene fecha, se crea sola una **tarea futura** para el responsable; completar la tarea resuelve la acción y viceversa.

## IA

- **Investigación de la empresa** (lee su sitio web) y un **informe de diagnóstico** listo para mandar al cliente.
- **Propuestas** redactadas por IA a partir de uno o más planes de precio. **Los precios los ponés vos**: la IA nunca los inventa. Una propuesta confirmada tiene link público para el cliente.

## Convertir en cliente

Un lead en propuesta o ganado se **convierte en proyecto** con un click: queda marcado como ganado y vinculado al proyecto nuevo.`,
        related: ['agentes-ia-capacidades', 'tareas-futuras-recurrentes'],
      },
      {
        id: 'finanzas',
        title: 'Finanzas',
        audience: 'admin',
        module: 'finanzas',
        summary: 'Ingresos, egresos, saldos, cuenta corriente de clientes, facturación electrónica AFIP/ARCA y un tablero de pendientes.',
        body: `**Finanzas** es la administración interna de la agencia. Acceden los admins y los roles habilitados; la **Configuración** (cuentas, categorías, items, impuestos) es solo para admins. Es un módulo en etapa de prueba: lo habilita el equipo de BlissTracker por workspace.

## Pestañas

- **Ingresos / Egresos** — movimientos con filtros, impuestos y cheques. Un cheque lleva su **factura asociada**: la del cliente (se descuenta de su saldo) o un N° de factura libre.
- **Saldos** — por cuenta y moneda, con acreditación de cheques y movimientos de fondos. Desde el detalle de una cuenta, **Ajustar saldo** suma o resta un monto (con su motivo) sin contarlo como ingreso ni egreso.
- **Resumen** — la foto del período.
- **Clientes** — cuenta corriente de cada cliente (ordenados A-Z, o por saldo): razón social, facturas, cobros y próximas acciones.
- **Pendientes** — tablero de cosas por hacer (reglas automáticas, extras y sugerencias con IA). Cada pendiente se puede asignar a un responsable y llega a su dashboard como tarea.

## Extras

Un extra es un trabajo adicional para un cliente, repartido entre empresa, proveedores y equipo, y cobrado en una o varias cuotas. Marcarlo **Terminado** no mueve plata: avisa en Pendientes qué cobrar. Cada cuota tiene **Registrar cobro**, donde elegís en qué banco entró. **Pagar al equipo** registra a quién se le deposita cuánto y desde qué cuenta (un egreso por persona).

Los montos se muestran siempre con sus decimales, tal cual se cargaron.

## Facturación electrónica

Desde Clientes se emiten **facturas electrónicas AFIP/ARCA**, con PDF oficial y QR, y también **notas de crédito y débito**. El padrón de AFIP completa los datos del cliente a partir del CUIT (razón social, dirección y condición de IVA); la razón social es la que sale en la factura. "Reconciliar" compara lo emitido con lo que registró ARCA. Si faltan datos para el PDF, el formulario te avisa antes de emitir.`,
        tips: [
          'Completá primero la Configuración (cuentas, categorías e impuestos): el resto de las pestañas depende de ella.',
          'Elegí en Preferencias el proyecto donde se crean las tareas de Pendientes.',
        ],
        related: ['preferencias', 'facturacion'],
      },
    ],
  },

  // ── Agentes IA (MCP) ──────────────────────────────────────────────────────
  {
    id: 'agentes-ia',
    label: 'Agentes IA (MCP)',
    icon: '🔌',
    articles: [
      {
        id: 'agentes-ia-conectar',
        title: 'Conectar un agente de IA (Grok u otro)',
        audience: 'todos',
        module: 'mcp',
        summary: 'Generá tu token en Preferencias → Agentes IA y pegalo en tu asistente para que trabaje en BlissTracker en tu nombre.',
        body: `BlissTracker tiene un **servidor MCP** (Model Context Protocol), el estándar que usan los asistentes de IA para conectarse a otras herramientas. Con él, un agente como **Grok** puede leer y cargar información en BlissTracker por vos: ver tu jornada, crear tareas, consultar métricas de marketing, cargar leads, etc.

## Paso a paso

1. Andá a **Preferencias → Agentes IA**.
2. Copiá la **URL del servidor MCP**.
3. Tocá **Generar token** (podés ponerle un nombre, ej. "Grok personal"). El token se muestra **una sola vez**: copialo en ese momento.
4. En tu asistente, agregá un conector remoto de tipo MCP. En Grok: \`grok.com/connectors\` → **Custom**. Pegá la URL y, como autenticación, el token como **Bearer**.

## Qué lee el agente al conectarse

Apenas se conecta, el servidor le manda instrucciones de uso y le pide que lea dos cosas antes de actuar:

- **\`bliss_guide\`** — la guía completa: qué puede y qué no puede hacer, las reglas del negocio y los flujos recomendados.
- **\`whoami\`** — quién es él (su nombre, su rol, qué hace y en qué proyectos lo sumaste al equipo), en nombre de quién actúa, si es admin y a qué módulos tiene acceso.

Así el agente sabe quién es y cuáles son sus límites desde el primer mensaje, sin que tengas que explicarle nada.

## Cada agente es parte del equipo

Un agente no es solo un token: tiene **nombre, color, rol de equipo y una ficha propia** (la abrís desde cualquier lugar donde aparezca su nombre). Ahí ves de quién es, en qué proyectos trabaja, qué hizo hoy / esta semana / este mes y qué tiene trabado esperándote.

- Se editan su nombre, su color, su rol y la descripción de qué hace desde **Panel → Equipo**, en el bloque "Agentes de IA" (o desde Preferencias → Agentes IA si es tuyo).
- Se suman al **equipo de un proyecto** igual que una persona, desde el botón "Editar" del equipo en la ficha del proyecto. Lo puede hacer un admin o cualquiera que ya sea del equipo de ese proyecto. Es una etiqueta para ordenar: el agente igual puede trabajar en cualquier proyecto si se lo pedís.
- En la pestaña **Tareas** de cada proyecto, lo que hace cada agente sale en su propia tarjeta en vez de mezclado con las tareas de su dueño, y podés filtrar por responsable.
- Si necesitás cambiarle el token (porque se filtró, por ejemplo), usá **Rotar token**: le das una credencial nueva sin perder su nombre, sus proyectos ni su historial.

## Ordenar tus agentes en carpetas

En **Preferencias → Agentes IA** podés agrupar tus agentes en carpetas (son tuyas: nadie más las ve). Con **+ Nueva carpeta** escribís un nombre o elegís un proyecto: si la vinculás a un proyecto, cada agente que pongas ahí **se suma solo al equipo de ese proyecto**, y al sacarlo de la carpeta deja ese equipo (salvo que alguien lo haya sumado a mano desde el proyecto).

- Cada agente se ve en una fila corta; tocala para ver su configuración (recordatorio y avisos).
- Para cambiarlo de carpeta usá **Mover a…** en su menú "⋯" (en la computadora también podés arrastrarlo).
- Para vincular una carpeta a un proyecto tenés que estar en el equipo de ese proyecto (o ser admin).

## Compartir un agente con el equipo

Si armaste un agente en Grok que le sirve a otros, abrí su fila en **Preferencias → Agentes IA**, encendé **"¿Es un agente que podés compartir con el equipo?"** y pegá su link para compartir. Tus compañeros de proyecto lo van a ver marcado como **Compartido**, con el botón **Agregar a mi cuenta** (en el equipo del proyecto, en su ficha y en Preferencias → "Agentes del equipo que podés agregar"). Apagarlo lo deja de mostrar, pero el link queda guardado.

Para que trabaje en BlissTracker, cada persona lo conecta con **su propio token**: lo que haga queda a nombre de quien lo usa.

## Duplicar y limpiar

- **Duplicar…** (menú "⋯" del agente) arma uno nuevo igual a otro —descripción, rol, color, recordatorio y avisos— con su propio token. Útil para "SEO – Cliente B" a partir de "SEO – Cliente A". Si el original era compartible, a la copia le falta cargar su propio link.
- Los agentes que no se usan hace más de 30 días aparecen como **Dormido**. Con **Dormidos** ves solo esos, y con **Seleccionar varios** podés revocarlos o moverlos de carpeta de una sola vez.`,
        tips: [
          'Si el agente no parece conocer las reglas, pedile: "leé bliss_guide y whoami antes de seguir".',
          'Un token por agente o dispositivo: así podés revocar uno sin cortar los demás, y cada uno aparece con su propio nombre y color en todo BlissTracker.',
          'Algunos asistentes (como Grok) guardan la lista de herramientas cuando configurás el conector y no se enteran de las nuevas. No hace falta reconectarlo: el agente puede consultar la lista actual con bliss_tools y usar las nuevas con bliss_run. Si preferís que las vea como herramientas propias, cambiá la URL del conector agregándole algo al final (ej. ?v=2).',
          'Si el agente usa BlissTracker sin tener ninguna tarea en curso, se le recuerda que registre en qué está trabajando, con las tareas que tiene planificadas para hoy, para que arranque una de esas en vez de crear otra. Elegís cada cuánto (o "nunca") en Preferencias → Agentes IA, en cada token.',
          'De fábrica el agente no recibe avisos: solo actúa cuando lo usás. Lo que pasó mientras no estaba le aparece solo al final de la primera respuesta —una tarea que te creó y completaste, una tarea suya que destrabaste, los comentarios que le dejaste—, sin que tenga que acordarse de buscarlo.',
          'Lo normal es un conector por agente: ese token ES su identidad, y es lo que agrupa su trabajo en su ficha, en Productividad y en los informes. Si en cambio varios agentes comparten un conector, pediles que pasen su nombre en el parámetro agentName y vas a ver "nombre del conector · nombre del agente" en tareas, comentarios y WhatsApp. Es un nombre que declara el propio agente: sirve para ordenar, no como control de seguridad.',
        ],
        related: ['agentes-ia-capacidades', 'agentes-ia-seguridad'],
      },
      {
        id: 'agentes-ia-capacidades',
        title: 'Qué puede (y qué no puede) hacer un agente',
        audience: 'todos',
        module: 'mcp',
        summary: 'Proyectos, tareas, la Nube del proyecto, equipo, marketing, SEO, contenido, ventas, Mailing, responder WhatsApp y EOS sí; Finanzas, solo leer; chat, calendario y RRHH todavía no.',
        body: `El agente usa **tus mismos permisos**: puede hacer lo que vos podés hacer en la app, nunca más. Si no tenés acceso a un módulo, el agente tampoco.

## Lo que sí puede hacer

- **Proyectos** — listar proyectos y su equipo; consultar el catálogo de servicios; **ver qué fuentes de datos tiene conectadas cada proyecto** (Analytics, Search Console, Google y Meta Ads, las redes, el sitio web), cuáles se vencieron y cuáles faltan. Conectarlas no lo puede hacer él — hay que pasar por el navegador —, pero te pasa el link exacto de la pantalla donde se conecta. Los admins pueden cambiar los servicios contratados de un proyecto.
- **Situación de la cuenta** — leer las hojas de un proyecto, corregir o completar la hoja actual y agregar una hoja nueva (la anterior queda en el historial). Lo que escribe aparece con tu nombre y la marca "vía <agente>". No puede borrar hojas.
- **Briefs** — leer el relevamiento del cliente (Marca, Memoria y los briefs por servicio) para trabajar con el tono, el público y lo que el cliente ya pidió. Solo lectura: completarlos o editarlos se hace desde la ficha del proyecto. Si la sección Briefs está apagada en ese proyecto, el agente no los ve.
- **Reuniones del proyecto** — leer las reuniones de la pestaña Reuniones: notas, resumen automático de la grabación (y la transcripción si la pide), asistentes, duración y los to-dos acordados con su responsable. Solo lectura: crear reuniones, editar las notas o manejar el cronómetro se hace desde la app.
- **Tareas** — ver la jornada de hoy; **buscar** entre tus tareas por texto, proyecto, estado o fecha (lo usa para no crear una tarea que ya existía); crear tareas (también futuras y recurrentes, y asignadas a otra persona); corregir el texto, el proyecto o la fecha de tus tareas; pasarle una tarea tuya a otra persona del equipo (le llega un aviso); iniciar, pausar, reanudar, completar, bloquear y desbloquear; corregir el tiempo de una tarea ya completada; y **registrar de una algo que ya hizo**, con los minutos que le llevó y, si no fue hoy, el día en que lo hizo (hasta el 1° del mes en curso: un mes cerrado ya se le informó al cliente).
- **Subtareas** — si una tarea está partida en pasos (su checklist), el agente los ve y puede **tildarlos a medida que los termina**, así seguís el progreso ("2 de 4") en el Dashboard mientras trabaja, en vez de enterarte solo cuando cierra la tarea. También puede anotar los pasos que va descubriendo al arrancar algo grande. Tildar el último paso no cierra la tarea: eso es una acción aparte.
- **Sin tareas duplicadas** — la guía les exige a los agentes buscar antes de crear una tarea, abrir una por tema (nunca una por día ni con la fecha en el título), poner los pasos y pendientes como subtareas en vez de textos largos, y preguntarte lo que necesitan **bloqueando la tarea a la que corresponde**, no con una tarea nueva para vos. Si encuentran duplicadas, pasan lo vigente a la que queda y borran la otra. De tus tareas solo pueden borrar las que te creó un agente y en las que todavía no registraste tiempo; si la creaste vos o ya trabajaste en ella, te dejan un comentario "Duplicada de #id" y decidís vos.
- **Comentarios y adjuntos** — comentar en una tarea para dejar avances o notas sin bloquearla (el comentario aparece con tu nombre y la marca "vía <agente>", y te llega un aviso) y adjuntar archivos: informes y borradores de texto, o archivos publicados en internet como imágenes o PDFs. Quedan en la Nube del proyecto, igual que los que adjuntás vos.
- **Nube del proyecto (Archivos)** — navegar y buscar en el repositorio de archivos del proyecto, **leer** el contenido de un archivo (texto, markdown, CSV, JSON, y el texto de PDFs y documentos de Word), **subir** archivos a la carpeta que le indiques (crea las carpetas que falten), crear carpetas, renombrar, mover y mandar a la papelera (reversible: también puede restaurar). No puede leer imágenes ni videos, ni vaciar la papelera del todo.
- **Tareas propias del agente** — el agente puede crear tareas que **ejecuta él mismo** (no vos): quedan en su propia lista de trabajo, puede tener varias en curso a la vez y no ocupan tu lugar de "una tarea en curso". También puede tomar las tareas que le delegues, devolvértelas y **borrar** las de su lista que todavía no completó (nunca tus tareas ni las ya completadas). Si algo lo frena, bloquea la tarea con un motivo para pedirte ayuda — ver abajo cómo se le contesta.
- **Equipo** — listar el equipo. Los admins además: asistencia y tardanzas de una persona, historial detallado de tareas y ver la jornada de otra persona (solo lectura).
- **Marketing** — salud del proyecto, GA4, Search Console (+ desglose por query, snapshot mensual, sugerencias IA), Domain Rating (+ actualizar), keywords (+ sugerir, dejar de trackear, histórico/heatmap, SERP y análisis IA), oportunidades SEO y plan de acción, las 5 redes, Meta y Google Ads, competidores, objetivos, informes y auditorías GEO (+ borrar, generar llms.txt, generar schema y vincular un hallazgo a una tarea). Puede agregar o sacar keywords y competidores, correr una auditoría GEO, regenerar un informe y refrescar todas las fuentes.
- **SEO avanzado** — Canibalización, Content Brief, Auditoría On-Page, Content Gap y PageSpeed Insights: correr, listar, ver y borrar (PageSpeed no tiene borrar). En Canibalización también puede **marcar un conflicto como resuelto** (con la acción, la nota y la fecha) y desmarcarlo, igual que una persona. **GEO Visibility** (menciones de marca en respuestas de IA): cargar preguntas y competidores a monitorear, y correr el chequeo (consume IA con búsqueda web — la acción más cara de Marketing). También el **inventario del blog**: leer cómo viene cada nota publicada (clics, impresiones, posición, alertas), cargarle URL, idioma y keywords, vincular traducciones e importar del sitio las notas que ya están publicadas. Y los **enlaces (backlinks)**: cargar los enlaces entrantes — a mano o importando un CSV de Ahrefs/Semrush/Search Console —, disparar el verificador que chequea si siguen puestos, leer el historial de cada uno, cargar los sitios que enlazan a la competencia, clasificarlos con IA y moverlos por el pipeline hasta marcarlos conseguidos. Lo de la competencia y el pipeline es **uso interno**: la guía le dice explícitamente al agente que eso no se publica nunca en un informe ni en el portal del cliente.
- **Contenido** — ver, crear, editar y borrar piezas; **subir la imagen o el video de la pieza** (queda también en la Nube del proyecto); ver historial y comentarios; comentar; enviar al dashboard del responsable; pedir aprobación al cliente. Mover una pieza de estado no le avisa nada al cliente: el único mail sale cuando se pide la aprobación.
- **Ventas** — dashboard y métricas; empresas, contactos y leads (crear, editar, borrar); cambiar estado y responsable; archivar; convertir a proyecto; próximas acciones y notas; investigación con IA, informe de diagnóstico y propuestas (generarlas, cambiar precios, servicios y firma, y corregir el texto bloque por bloque sin regenerarlas).
- **WhatsApp** — leer las conversaciones y **responder con texto** dentro de la ventana de 24 hs desde el último mensaje del contacto. El mensaje sale a tu nombre y en la bandeja queda rotulado con el nombre del agente. **El agente tiene prioridad sobre el bot**: cuando toma una conversación o responde, el bot deja de contestar ahí y el chip muestra "Agente «nombre»". También podés asignarle una conversación a tu agente desde el chat, en el selector **"La atiende mi agente"**. En la configuración del bot podés activar **"Darle prioridad a los agentes de IA"**: el bot espera unos minutos antes de responder y, si en ese rato un agente o una persona toma la conversación, no contesta. Para que el bot vuelva a atenderla, elegí **"La atiende el bot"**. También puede **fijar o desfijar** una conversación (el mismo pin 📌 compartido de la bandeja, lo ve todo el equipo).
- **Mailing** — leer la configuración (sin credenciales), las bases, los contactos y las campañas con sus métricas; **armar y editar borradores** (asunto, contenido, bases, test A/B de asunto), subir imágenes, calcular la audiencia, **mandar una prueba** a direcciones del equipo, preparar el reenvío a quienes no abrieron, desprogramar y borrar borradores, y **lanzar** una campaña (ahora o programada), **pausarla, reanudarla o cancelarla**. Con los contactos: armar bases (segmentos), corregir nombres, **dar de baja** a quien lo pida y **sumar contactos** de a 50 (entran suscriptos y queda registrado que los cargó el agente; a quien se dio de baja no lo vuelve a suscribir). Cuando un agente **lanza o programa una campaña**, el equipo del proyecto recibe un aviso en la campana con el nombre del agente y a cuántos contactos sale. Conviene pedirle que la lance solo después de revisar la prueba.
- **EOS** (solo si sos admin u owner) — **leer todo**: la Visión, las Personas (Analizador, faltas y organigrama), el Scorecard con sus números (manuales y automáticos) y las notas de cada mes, los Asuntos, los Procesos, las Rocas, los To-Dos y la reunión de cada semana, y la Evaluación. **Escribir**: crear y actualizar Asuntos (y darlos por resueltos con lo decidido), crear y tildar To-Dos y mandarlos al dashboard del responsable, crear Rocas y actualizar su estado y avance, cargar valores de las métricas manuales del Scorecard, y documentar Procesos paso a paso. También puede **agregar** a las notas de la reunión (por ejemplo, pasar en limpio el acta de la L10) y a la nota del mes del Scorecard: lo que agrega aparece al instante si alguien las tiene abiertas, queda firmado con el nombre del agente y la hora, y nunca borra ni reemplaza lo que escribió el equipo. La información de Personas y de la Evaluación es sensible: la guía le pide al agente que no la copie a tareas, comentarios ni nada que vea el resto del equipo.
- **Finanzas** (solo si tenés acceso al módulo) — **solo leer**: el resumen del mes y su evolución, los saldos por cuenta, los ingresos y egresos, los cheques, la cuenta corriente de cada cliente y la antigüedad de lo que deben, las facturas, los extras y los pendientes. Podés preguntarle "¿quién me debe y hace cuánto?" o "¿cómo cerró noviembre?". No puede cargar, corregir ni borrar nada, ni emitir facturas. La guía le pide que no copie estos datos a tareas, comentarios ni nada que vea el resto del equipo o un cliente; tené en cuenta que lo que lee pasa por el proveedor de IA que uses.

## Cuando el agente se traba (y cómo le contestás)

Si al agente le falta algo para seguir —un acceso, un dato, tu aprobación— **bloquea la tarea con un motivo**: ese motivo es su pregunta. Te llega a la campanita ("Tu agente «X» bloqueó…") y la tarea aparece primero en la pestaña **Agentes** del Dashboard, en "Necesitan tu ayuda".

Para contestarle, tocá **Desbloquear**: se abre una ventana que te muestra qué preguntó y te deja escribir la respuesta. Lo que escribís queda como comentario de la tarea, que es donde el agente lo lee. **Es la forma de aprobarle o rechazarle algo.** La respuesta es opcional: si lo que lo frenaba se resolvió afuera (le diste el acceso, publicaste lo que faltaba), desbloqueá sin escribir nada.

La tarea vuelve a su lista **como pausada**, no en curso: el agente solo trabaja cuando lo usás, así que nadie está trabajando en ese momento (si quedara "en curso" sumaría horas de trabajo que no existieron, y el tiempo de tus agentes se le factura al cliente). La próxima vez que lo uses, el agente ve la novedad, lee tu respuesta y la retoma. Mientras eso no pase, la fila dice "Desbloqueada: la retoma la próxima vez que uses el agente".

Si lo que le contestaste no le alcanza, vuelve a bloquearla preguntando de nuevo. Y si preferís hacerla vos, el menú ⋯ tiene "Devolverme la tarea".

### Que no haya que esperar a usarlo

Hoy un agente se entera de sus novedades cuando lo volvés a usar (ver abajo). Hay dos formas de avisarle antes, y por ahora las dos están ocultas:

- **Webhook** — le mandamos un aviso a una URL tuya cuando hay una novedad. Solo sirve si tenés algo escuchando (n8n, un script, un bot propio) que después vaya a buscar el detalle. Grok en grok.com no puede recibirlo: es un chat, no tiene dirección. Si a un agente ya le habías cargado uno, lo seguís viendo en **Preferencias → Agentes IA**, en "Avisarle cuando hay novedades", y desde ahí lo podés quitar.
- **Despertador** — BlissTracker invocaba al agente por la API del proveedor cuando había una novedad. Está apagado: era el único canal que gastaba plata del workspace sin que nadie lo pidiera en el momento, y no se estaba usando.

El código de los dos sigue en el producto y se pueden volver a ofrecer.

Y sin configurar nada: la próxima vez que uses el agente, sus novedades aparecen solas al final de la primera respuesta, sin que tenga que acordarse de buscarlas.

## Lo que todavía no puede hacer

- Chat, notificaciones, Calendario, links y accesos de proyectos. Crear o editar reuniones del proyecto y sus notas (leerlas sí) y editar Briefs (leerlos sí).
- En Finanzas: cargar, editar o borrar movimientos, emitir, anular o mandar facturas, acreditar cheques, ajustar saldos, resolver pendientes y cambiar la configuración.
- RRHH (vacaciones, legajos, beneficios) y Gamification.
- En EOS: editar la Visión, calificar personas, cargar o levantar faltas, tocar el organigrama, responder o abrir/cerrar la Evaluación, crear o editar métricas del Scorecard, manejar la reunión (participantes, iniciar y finalizar), corregir o borrar notas ya escritas y borrar cualquier cosa. Son decisiones del equipo.
- En WhatsApp: mandar plantillas o reabrir conversaciones vencidas (tienen costo), mandar imágenes o archivos, y configurar el bot o las automatizaciones.
- En Mailing: cargar credenciales del remitente, importar contactos en masa (CSV o desde Ventas), cambiar el email de un contacto o volver a suscribirlo, y borrar contactos o una campaña ya lanzada.
- Administración: invitar o desactivar personas, roles, preferencias, módulos, facturación.
- En tareas: borrar las tuyas (solo puede borrar las del agente), editar o pasar tareas de otras personas, destacarlas, moverlas al backlog o seguirlas.
- Subir archivos al chat, ni **conectar** integraciones (Google, Meta, TikTok, LinkedIn): conectar necesita el navegador — lo que sí puede es decirte qué falta y pasarte el link. A una tarea, a la Nube del proyecto y a una pieza de Contenido sí puede subir.

## Acciones que el agente confirma antes

Las que tienen efecto hacia afuera o consumen IA: mandarle algo al cliente (un WhatsApp, pedir aprobación, comentarios visibles en el portal, confirmar una propuesta), borrar (incluido mover o mandar a la papelera archivos de la Nube que no subió él), convertir un lead, y correr auditorías, informes, investigaciones o propuestas con IA, que gastan el presupuesto de tokens del workspace.`,
        tips: [
          'Pedile al agente que use executor "agent" en las tareas que va a hacer él: así no se mezclan con las tuyas.',
          'El tiempo de tus agentes SÍ cuenta como horas del proyecto: se le informa al cliente como trabajo hecho y consume las horas contratadas, igual que el tuyo. Lo que no toca son las métricas con las que se te evalúa (tus horas, tu Δ horas, tu asistencia): esas siguen midiendo solo lo tuyo, y el dato de los agentes aparece al lado, en "Sus agentes de IA".',
          'Para pasarle una tarea tuya al agente: menú ⋯ de la tarea → "Delegar a mi agente". Al crear una tarea, en "Asignar a" elegí tu agente. Todo lo que hacen tus agentes está en la pestaña Agentes del Dashboard; si uno se traba, te avisa a vos y le contestás desde ahí.',
        ],
        related: ['agentes-ia-conectar', 'agentes-ia-seguridad', 'como-usa-la-ia'],
      },
      {
        id: 'agentes-ia-seguridad',
        title: 'Seguridad y tokens de agentes',
        audience: 'todos',
        module: 'mcp',
        summary: 'Cada token es tuyo y hereda tus permisos; todo queda a tu nombre; podés revocarlo cuando quieras.',
        body: `## Cómo funciona el token

- Cada token pertenece a **una persona en un workspace**. Todo lo que el agente hace queda registrado **a tu nombre**, como si lo hubieras hecho vos desde la app.
- El token **hereda tus permisos reales**: rol, módulos, proyectos privados. Si te sacan acceso a algo, el agente lo pierde en el mismo momento.
- BlissTracker no guarda el token en claro: por eso se muestra una sola vez. Si lo perdés, generá otro.

## Revocar

En **Preferencias → Agentes IA** ves tus agentes con su último uso; **Revocar** está en el menú "⋯" de cada uno. Revocar corta el acceso al instante.

Cuando un admin **desactiva a una persona**, todos sus tokens se revocan solos. Si la reactivan, tiene que generar uno nuevo.

## Buenas prácticas

- No compartas el token: es equivalente a tu sesión.
- Revisá lo que el agente propone antes de confirmar acciones que llegan al cliente.
- El equipo de BlissTracker puede ver qué agentes están conectados en cada workspace (sin ver los tokens).`,
        related: ['agentes-ia-conectar', 'agentes-ia-capacidades', 'equipo'],
      },
    ],
  },
]

// Lista plana de todos los artículos (para búsqueda y resolución por id).
export const ALL_ARTICLES = WIKI_CATEGORIES.flatMap(c =>
  c.articles.map(a => ({ ...a, categoryId: c.id, categoryLabel: c.label, categoryIcon: c.icon }))
)

export function findArticle(id) {
  return ALL_ARTICLES.find(a => a.id === id) || null
}
