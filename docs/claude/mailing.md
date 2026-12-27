# Mailing (Marketing → Mailing)

Email marketing **por proyecto**: cada cliente tiene su remitente, sus bases de contactos, sus campañas y sus métricas. Vive como sección de Marketing (`?tab=mailing&sub=campanas|bases|configuracion`), con flag propio.

## Gate

- **Feature flag `mailing`** (`stage: 'testing'`, opt-in por workspace desde SuperAdmin). Es opt-in por el riesgo operativo: un mal uso quema la reputación del dominio de un cliente.
- Además pasa por **los mismos gates que el resto de Marketing**. Las rutas cuelgan de `/api/marketing/projects/:id/mailing` y se montan en `marketing.routes.js` **después** de `requireProjectModulePrefix('marketing')`, así heredan:
  - auth,
  - flag `marketing`,
  - `moduleAccessGuard('marketing')`,
  - privacidad del proyecto,
  - el 404 `PROJECT_MODULE_DISABLED` de un proyecto con Marketing apagado.
- **Escritura** con `canWrite` (admin/owner o equipo del proyecto), igual que el resto de Marketing.
- **Frontend:**
  - `Marketing.jsx` saca la sección de la navegación sin el flag (`hiddenSections`).
  - `preferences/modules.jsx` no la ofrece en "Pestañas visibles".
  - `marketingPending.service.js` (Prioridades) la saltea: todavía no aporta hallazgos.

## Proveedores — las credenciales son del CLIENTE

`MailingConfig` (una por proyecto) guarda el proveedor y **su** credencial:
- una API key de Resend,
- credenciales IAM de Amazon SES (access key, secret, región, configuration set opcional),
- o host/puerto/usuario/contraseña SMTP.

`credentials` es un JSON **cifrado** (`lib/encryption.js`) que nunca vuelve en una respuesta: `publicConfig` expone sólo `configured` + `credentialsHint` (`re_…1234` o host/usuario). Que la credencial sea del cliente es la decisión central: la reputación de envío y el costo quedan de su lado. La API key de Resend **de la plataforma** (`services/email/_shared.js`, mails transaccionales) no se usa nunca para esto.

- **Interfaz común** (`services/mailing/providers/`):
  - `sendBatch(creds, messages)` → `[{ ok, messageId?, error?, retryable?, fatal? }]`
  - `verify(creds, ctx)`
  - `PER_TICK`
  - `supportsWebhooks`

  Para sumar un proveedor (SES, Brevo…) alcanza con un archivo más y registrarlo en `providers/index.js` + `PROVIDER_KEYS`.
- **Resend:**
  - Envía con la Batch API (100 por request, modo `permissive`, 600 ms entre requests por el rate limit por cuenta).
  - `verify` hace tres cosas:
    1. lista los dominios y exige el del remitente `verified`;
    2. avisa si el dominio tiene el tracking propio de Resend (los links se reescribirían dos veces);
    3. **crea solo el webhook** de entregas/rebotes/quejas en la cuenta del cliente y guarda su `signing_secret` cifrado;
    4. **lee el plan de la cuenta** (ver "Plan de la cuenta de Resend" abajo).
  - Con una key de solo envío (`restricted`) no puede crear el webhook: la UI ofrece crearlo a mano y pegar el `whsec_…` (`PUT .../config/webhook-secret`).
- **Amazon SES** (`@aws-sdk/client-sesv2`, `SendEmail` con contenido `Simple` + `Headers` para el one-click):
  - `verify` llama a `GetAccount`: el envío no puede estar pausado, y avisa si la cuenta está en **sandbox**.
  - Exige que el dominio o el email del remitente estén verificados (`GetEmailIdentity`).
  - Guarda la `MaxSendRate` de la cuenta **dentro de las credenciales**, para que el envío la respete (pausa entre mails = 1/tasa).
  - Avisa si el tope diario supera la cuota de 24 h.
  - Permisos IAM mínimos: `ses:SendEmail`, `ses:GetAccount`, `ses:GetEmailIdentity`.
  - Los rebotes llegan por **SNS** (ver "Webhook de SES" abajo), que la persona configura en AWS siguiendo los pasos de la pantalla.
- **SMTP:**
  - Usa `nodemailer` (v11) con pool. Desde la v11, nodemailer no arma un mensaje con una dirección mal formada (texto después de la dirección, dos en una, comillas alrededor) y falla con `EENVELOPE` antes de conectar: `classify` lo trata como falla permanente de ESE mensaje, no como caída de conexión que corta el lote.
  - **SSRF:** `assertPublicSmtpHost` rechaza hosts locales, IPs privadas y dominios que resuelven a una privada. Solo acepta los puertos 25/465/587/2525. Se valida al guardar y antes de cada lote, porque el DNS puede cambiar.
  - **No hay rebotes asincrónicos**, solo los rechazos sincrónicos del servidor, y la UI lo avisa.
- **Errores:**
  - `fatal` (auth, dominio no verificado): la config pasa a `invalid` y los envíos vuelven a la cola **sin gastar intento**, porque no es culpa de los destinatarios.
  - `retryable` (429, 5xx, SMTP 4xx, red caída): backoff de 5/30/120 min hasta 3 intentos.
  - El resto es permanente (`failed`).

## Modelo

- **Contactos:** `MailingContact` es **único por proyecto + email**. La baja es por cliente ("no me escribas más"), no por base.
  - `status`: `pending | subscribed | unsubscribed | bounced | complained`.
  - `fields` (Json) son las variables personalizadas.
  - `MailingList` + `MailingListMember` es N–N: un contacto puede estar en varias bases.
- **`MailingCampaign`:**
  - `blocks` (lo que se edita) + `html`/`text` (snapshot congelado al lanzar).
  - `showBrandFooter` (default `true`): si lleva el pie de marca del proyecto. Se copia al duplicar y al reenviar.
  - `includeListIds`/`excludeListIds`.
  - Contadores desnormalizados de métricas (únicos por destinatario).
- **`MailingSend`** es una fila por destinatario, y es a la vez **la cola** (`status` + `nextAttemptAt` + `claimedAt`) y el registro de qué pasó con ese mail. `token` (aleatorio, 144 bits) identifica el envío en el pixel, los links y la baja sin exponer ids.
- **`MailingLink`/`MailingClick`:** las URLs de la campaña numeradas al lanzar, y los clics únicos por link.
- **`MailingDailyUsage`:** `(projectId, date)` en la tz del workspace. Es la fuente del tope diario.

## Audiencia — incluir y excluir

Los contactos `subscribed` que están en **alguna** base incluida y en **ninguna** excluida (`audience.js` `audienceWhere`). La consulta es sobre `MailingContact`, así que quien está en tres bases incluidas recibe **un** mail: el dedup lo da el modelo. Sin bases incluidas la audiencia es vacía, nunca "todos". Se resuelve **al lanzar**: una programada calcula su audiencia a la hora de salir.

## Envío — tope diario y lotes

1. **Lanzar** (`dispatcher.launchCampaign`):
   - valida `readinessProblems`: config `active`, remitente, dirección postal, asunto, contenido y bases;
   - congela el HTML/texto con los links numerados;
   - crea los `MailingSend` en `queued` en tandas de 1000, dentro de una transacción.

   Pasar de `draft|scheduled` a `sending` es un `updateMany` condicional, así dos clics no lanzan dos veces.
2. **Cron `mailingDispatch` cada minuto** (`runCron`, lease en DB):
   1. lanza las programadas vencidas;
   2. devuelve a la cola los envíos que quedaron en `sending` más de 15 min (proceso caído);
   3. para cada proyecto con campañas en `sending`, solo si el workspace tiene el flag y está `active`/`trialing` (`enabledWorkspaceIds`):
      - se saltea si está **fuera de la ventana horaria** (`sendWindowStart`/`End`, hora de pared del workspace; puede cruzar la medianoche);
      - toma `min(tope del día − usado hoy, PER_TICK del proveedor)` envíos en orden FIFO por lanzamiento;
      - los reclama (`queued → sending`) y **re-chequea el estado del contacto** (si se dio de baja mientras esperaba, `cancelled`);
      - manda y registra todo en una transacción, incluido el `+N` del uso diario.

   El tope efectivo es `min(MailingConfig.dailyLimit, setting mailingMaxDailyPerProject, tope diario del plan del proveedor)` (el último solo existe en el plan gratuito de Resend, ver abajo). El setting de plataforma (SuperAdmin → Configuración, default 10.000, 0 = sin techo) es un techo global que protege al proceso web: el envío corre en el mismo proceso que la API (ver la deuda de escalabilidad de los crons en `CLAUDE.md`).
3. Lo que no entra hoy sale mañana. `schedule.js` `estimateFinish` estima el día en que termina. Cuenta lo que ya hay en cola de otras campañas del proyecto, que sale antes. La estimación se muestra al lanzar y en el progreso.
4. **Pausar / reanudar / cancelar** cambian el estado de la campaña: el dispatcher solo toma campañas en `sending`, y cancelar marca los `queued` como `cancelled`. Una campaña lanzada no se edita: se duplica.
5. **Prueba** (`POST .../test`): hasta 5 direcciones, con datos de ejemplo y sin tracking. No consume el tope ni cuenta en métricas.

## Plan de la cuenta de Resend

Resend no devuelve el nombre del plan, pero `GET https://api.resend.com/usage` (desde oct-2026; el SDK 6.x no lo trae, va por `fetch` en `providers/resend.js` `usage`) da consumo y límites, y el plan se **deduce**: `emails.daily.limit` es 100 en el gratuito y `null` en cualquier pago; `emails.monthly.limit` escala con el plan (3.000 Free, 50.000 Pro…). Ambos cuentan **todo** lo que manda (y recibe) la cuenta, no solo las campañas. Requiere key de acceso completo: con una de solo envío responde 401/403 y la UI lo explica.

- **Al verificar**, los límites (`accountQuota: { plan, daily, monthly, checkedAt }`) se guardan **dentro de las credenciales cifradas**, igual que la `maxSendRate` de SES — sin columna ni migración. Si no se pudo leer, se borran los viejos (pudo cambiar de plan). `publicConfig` expone `accountQuota` (no es secreto). Aviso si `dailyLimit` supera el tope diario del plan, o si el cupo del mes ya está agotado.
- **El tope diario del plan recorta el tope efectivo** (`schedule.js` `effectiveDailyLimit` `providerDailyQuota`) en el dispatcher y en la estimación. Sin esto, en el plan gratuito el calentamiento (50, 75, 113…) chocaba contra los 100/día al tercer día.
- **Cuota agotada igual** (la cuenta pudo gastarla con otros envíos del cliente): Resend responde 429 `daily_quota_exceeded`/`monthly_quota_exceeded`, `classify` lo marca con `quota`, y el dispatcher devuelve esos envíos a la cola **sin gastar intento** con `nextAttemptAt` en la renovación (00:05 UTC del día siguiente, o del 1° del mes siguiente) y corre el resto de la cola del proyecto a esa misma hora, para no pegarle a la API en cada tick.
- **Consumo en vivo:** `GET .../config/usage` (tarjeta "Plan de Resend" en Configuración, barras del mes y del día). La estimación de lanzamiento (`capacityInfo`) trae `providerMonthly` (cacheado 1 min por proyecto) y el modal avisa si la audiencia + la cola superan lo que queda del mes: en el gratuito queda en cola hasta la renovación; en uno pago sale solo si la cuenta tiene el pago por uso activado.

## Contenido — bloques, no HTML

`render.js` convierte los bloques (`heading | text | image | button | divider | spacer | social`) en HTML de mail: tablas + estilos inline, 600 px.

- **Nunca se acepta HTML escrito por la persona.** El texto rico se guarda como **JSON de TipTap** y se convierte en el servidor con `@tiptap/html/server`, con el mismo set de extensiones que `MailTextEditor.jsx`; hay que mantenerlos en sync.
- Lo demás son datos validados por `sanitizeBlocks`: URLs solo http(s)/mailto, colores `#RRGGBB`.
- TipTap se carga **perezoso** (`loadTiptap`): requerirlo arriba lo cargaría en cada require de la app, y Jest no puede parsear happy-dom. Por eso `tests/unit/mailingRender.test.js` lo mockea.
- El **pie** (nombre + dirección postal + "Darme de baja") y el **pixel** se agregan siempre y no se pueden sacar desde el editor.
- **Redes y pie de marca** (dic 2026, pedido de clientes: "una firma o los links a las redes"). Mismo patrón que Mailchimp/Brevo/MailerLite: un bloque de redes con íconos + datos de marca guardados una vez.
  - **Bloque `social`:** `{ links: [{ network, url }], style: color|dark|gray, align }`. Redes en `SOCIAL_NETWORKS` (instagram, facebook, linkedin, tiktok, youtube, x, threads, whatsapp, pinterest, website, email), espejo en `SocialLinksEditor.jsx`. Al agregarlo en el editor viene precargado con las redes del pie de marca.
  - **`normalizeSocialUrl`:** acepta la URL, el `@usuario` (se arma el perfil; LinkedIn no, porque puede ser `in/` o `company/`), un dominio sin `https`, un email (→ `mailto:`) o un número de WhatsApp (→ `wa.me`). Lo que no entiende se descarta al guardar. Los links de redes se trackean como cualquier otro.
  - **Íconos:** PNG fijos en `frontend/public/mail-icons/<estilo>/<red>.png` (círculo + glifo blanco, 96 px que se muestran a 32), servidos por el host de la app (`frontendBase()`, el mismo de las páginas de baja). Tienen que ser PNG en una URL pública y permanente: Gmail y Outlook no muestran SVG, y un mail enviado los pide meses después. **No renombrar ni borrar esos archivos**: los mails ya enviados apuntan ahí. Los genera `backend/scripts/gen-mail-icons.js` (a mano, con `simple-icons` (CC0) + `@resvg/resvg-js` instalados aparte; las instrucciones están en el encabezado); LinkedIn ya no está en simple-icons y su glifo se dibujó aparte, y web/email salen de `lucide`. Para sumar una red: generar los 3 PNG, agregarla a `SOCIAL_NETWORKS` en los dos lados.
  - **Pie de marca** (`MailingConfig.brandFooter`, JSON validado por `sanitizeBrandFooter`): `{ signature (TipTap), links, iconStyle, align: left|center }`. Se carga en Configuración → "Pie de marca" (el sitio del proyecto, `Project.websiteUrl`, se ofrece con un botón, no se precarga solo: guardar la config no tiene que prender un pie que nadie pidió). Va dentro de la tarjeta, después del cuerpo y arriba del pie legal; la firma en 14 px gris y con las líneas juntas. Sin firma ni links válidos se guarda `null` (= no hay pie). La campaña lo saca con `showBrandFooter: false` (tilde en el editor, debajo de los bloques). También sale en la versión de texto.
- **Variables:** `{{nombre}}`, `{{apellido}}`, `{{email}}`, `{{campo.x}}` y `{{nombre|default}}`. Se escapan en HTML porque vienen de un CSV o de un formulario.
- **Vista previa:** `POST .../preview` usa el mismo render que el envío, así lo que se ve es lo que sale.
- **Imágenes:** `POST .../images` (multipart), magic bytes PNG/JPG/GIF/WEBP, nunca SVG. Van a R2 con **URL pública permanente**: un mail enviado la pide meses después, así que no puede ser una URL firmada. Sin R2 configurado responde 503 y se pega una URL.

## Tracking propio y baja

Es igual para todos los proveedores, así las métricas se comparan entre clientes (en Resend se pide desactivar su tracking).

- **Pixel:** `GET /api/public/mailing/o/:token.gif`. Responde el GIF **antes** de registrar.
- **Clic:** `GET /api/public/mailing/c/:token/:idx` hace un 302 a `MailingLink.url`.
  - La URL sale de la DB, **nunca del request**, así que no es un open redirect.
  - No se trackean `mailto:` ni links con variables adentro (una URL por destinatario no entra en una fila).
  - Un clic también cuenta como apertura.
- **"Primera vez" por destinatario:** se resuelve con `updateMany where firstX: null`, así dos requests simultáneos no cuentan doble (Gmail suele pedir el pixel dos veces).
- **Límite de requests:** los dos endpoints de tracking están **exentos del `globalLimiter`** (`app.js`). Los piden los proxies de imágenes de Gmail/Outlook desde pocas IPs compartidas, y con el límite por IP una campaña grande cortaría el tracking y los clics darían 429.
- **Aperturas:** son **estimadas** (Apple Mail precarga las imágenes, otros las bloquean). La UI lo aclara; los clics son el dato confiable.
- **Baja:**
  - Header `List-Unsubscribe` (link one-click + `mailto:`) + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. Gmail y Yahoo lo exigen a los envíos masivos desde 2024. El one-click es `POST /api/public/mailing/u/:token`: **cualquier POST da de baja** (Gmail manda `form-urlencoded`).
  - El link del pie lleva a la página pública `/baja/:token` (`pages/MailingUnsubscribe.jsx`, dominio raíz). Pide confirmar con un botón: los antivirus de correo abren todos los links de un mail, y dar de baja al abrir daría de baja a gente que no lo pidió.
  - Un contacto `bounced`/`complained` no se "degrada" a `unsubscribed`.

## Webhook de Resend

`POST /api/mailing/webhook/resend/:token`, montado con `express.raw()` antes de `express.json()` (como Stripe/Chakra). El `token` (`MailingConfig.webhookToken`) identifica el proyecto y la firma Svix se valida con el secreto de **ese** proyecto.

- `email.delivered` → `delivered`.
- `email.bounced` con tipo `Permanent`/sin tipo → **suprime el contacto** (`bounced`). `Transient` (casilla llena) solo se anota.
- `email.complained` → suprime (`complained`).

Volver a mandarle a una dirección que no existe, o a quien marcó spam, es lo que más castiga la reputación del dominio.

## Webhook de SES (SNS)

`POST /api/mailing/webhook/ses/:token`, montado con `express.raw({ type: () => true })` porque SNS manda `text/plain` aunque el cuerpo sea JSON.

- **Firma** (`lib/snsVerify.js`, sin dependencias): se arma el texto firmado según el `Type` y se verifica con el certificado (v1 SHA1 / v2 SHA256). El certificado se baja solo de `https://sns.<región>.amazonaws.com/…pem`; si aceptara cualquier host, un atacante firmaría con el suyo y nos haría suprimir direcciones válidas.
- **`SubscriptionConfirmation`:** se confirma solo (GET al `SubscribeURL`, también restringido a SNS) y **se fija el tópico** en `MailingConfig.webhookId`. Desde ahí, un mensaje de otro tópico (otra cuenta de AWS suscripta a la misma URL) recibe 403.
- **Formatos:** acepta las notificaciones de identidad (`notificationType`) y el event publishing de un configuration set (`eventType`). `Bounce` `Permanent`/`Undetermined` suprime, `Transient` no; `Complaint` suprime; `Delivery` marca entregado. Usa el mismo `applyProviderEvent` que Resend.
- `webhookConfigured` en la forma pública es "hay tópico confirmado" para SES y "hay secreto" para Resend.

## Contactos

- **Alta manual** (`POST .../contacts`): si el email ya existe se suma a las bases **sin cambiar su estado**.
- **Estados a mano:** a `unsubscribed` desde cualquiera, y a `subscribed` **solo desde `bounced`** (la dirección se corrigió). Nunca se re-suscribe a quien pidió la baja o marcó spam.
- **Importación CSV:**
  - El archivo se parsea **en el browser** (`components/marketing/mailing/csv.js`, espejo del parser de `lib/backlinksCsv.js`: BOM, `;` del Excel en español, comillas).
  - Muestra el mapeo de columnas: email, nombre, apellido, variable personalizada (`{{campo.<clave del encabezado>}}`) o ignorar.
  - Manda **tandas de 2000 filas** (`express.json` corta en 1 MB).
  - Dos pasos con `dryRun`, como la importación de enlaces.
  - **Exige declarar el consentimiento** (`consent: true`, queda en `consentSource`).
  - Un email existente completa los datos que faltan y se suma a las bases, pero **conserva su estado**; los suprimidos se informan aparte.
- **Importar desde Ventas** (`controllers/mailing/crm.controller.js`):
  - Trae los `Contact` del CRM con email.
  - Filtros: empresas con leads en ciertos estados/orígenes, o solo el contacto principal del lead; los archivados quedan afuera salvo que se pidan.
  - Destino: **una base**.
  - El nombre se parte en nombre/apellido, y empresa, cargo y rubro quedan como `{{campo.empresa|cargo|rubro}}`. Guarda `crmContactId`.
  - Es una importación **puntual**, no sincronización en vivo: el filtro queda en `MailingList.crmFilter` y "Volver a sincronizar" (`POST .../lists/:listId/crm-sync`) la repite, sumando los nuevos sin re-suscribir a nadie.
  - Tope de 20.000 contactos por corrida (`truncated` en la respuesta).
  - **Requiere acceso a Ventas** (flag `ventas` + `hasModuleAccess(req,'ventas')`), porque los contactos del CRM son del workspace, no del proyecto.
  - La lógica de alta es la misma de la importación CSV: `services/mailing/importer.js` `importRows`, que comparten las dos.
- **Borrar un contacto pierde su supresión:** una importación posterior lo volvería a crear suscripto. La UI lo advierte y sugiere dar de baja en vez de borrar.

## Formulario público de suscripción y doble opt-in

Cada base puede tener un formulario (`POST .../lists/:listId/form { enabled }`). Activarlo genera `MailingList.publicFormToken`; desactivarlo lo borra, y reactivarlo genera **otro** token, así el código viejo no revive. Se configura desde el ícono de la base (`ListFormModal.jsx`): doble opt-in, página de destino (`formSuccessUrl`, solo `https://`) y el **snippet HTML** para pegar en la web del cliente.

- **Endpoint:** `POST /api/public/mailing/subscribe/:formToken` (`services/mailing/optin.js`).
  - Acepta form-urlencoded (form HTML → **303** a `formSuccessUrl` o a `/suscripcion?estado=…`) o JSON (fetch → `{ ok, status }`).
  - Campos: `email`, `nombre`/`apellido` y el honeypot `website`.
  - **CORS abierto solo para este path** (`subscribeCors` en `app.js`, sin credenciales). El resto de la API sigue aceptando solo los orígenes de blisstracker.
  - Limiter propio: 20 por hora por formulario + IP, porque cada envío puede disparar un mail.
- **Reglas:**
  - Con doble opt-in (default) el contacto nuevo queda `pending`, **sin `consentAt`**, y recibe el mail de confirmación por el proveedor del proyecto (si la config no está activa, 503).
  - Quien se había **dado de baja siempre confirma**, aunque la base no pida doble opt-in: si no, cualquiera podría re-suscribir a otro escribiendo su email.
  - Rebotados y quejas se ignoran en silencio.
  - La respuesta **no depende de si el email ya existía**, para no filtrar quién está en la base.
  - La confirmación no se reenvía más de una vez cada 10 min (`confirmSentAt`), así el form no sirve para bombardear una casilla ajena.
- **Confirmar:** el link del mail lleva a `/confirmar-suscripcion/:token` (`pages/MailingSubscription.jsx`), que pide **un clic** (los antivirus de correo abren los links solos) → `POST /api/public/mailing/confirm/:token`. Eso pasa el contacto a `subscribed` con `consentSource: 'form_double_optin'`. El link vence a los 7 días (410).
- Un `pending` está en la base pero no recibe campañas, porque la audiencia solo toma `subscribed`.

## Calentamiento del dominio

`MailingConfig.warmupEnabled` + `warmupStartedAt`. Un dominio que nunca mandó volumen y de golpe manda miles es lo que más desconfianza genera en Gmail/Outlook.

- **La curva** (`schedule.js` `warmupLimit`): el tope del día arranca en 50 y crece 50% por día (50, 75, 113, 169, 253, 380, 570…), y llega a 10.000 en unas dos semanas.
- **El tope efectivo** (`effectiveDailyLimit`) es el menor entre el configurado, el techo de plataforma y la curva del día. Lo usan el dispatcher y la estimación.
- **La estimación** (`estimateFinish` con `limitForDay`) recorre día por día, porque con un tope que crece no hay fórmula cerrada.
- **Prender y apagar:** prenderlo arranca la curva hoy. Apagarlo la descarta, así que volver a prenderlo empieza de nuevo en 50, que es lo prudente después de una pausa.

## A/B de asunto

`MailingCampaign.subjectB` + `abTestPercent` (10/20/30/50/100) + `abWaitHours` (1–72); `MailingSend.variant`.

- **Al lanzar** (`assignVariants`): la audiencia se baraja y el `abTestPercent`% se parte mitad A / mitad B en `queued`. El resto queda en el estado **`held`**, que el dispatcher no toma. Con 100%, o con una audiencia de menos de 100 personas (`AB_MIN_TEST`), se parte toda y no hay nadie esperando.
- **El ganador** (`decideAbTests`, en cada tick) se elige cuando pasaron `abWaitHours` desde el lanzamiento **y** la prueba terminó de salir. Con el tope diario la prueba puede tardar más que la espera, y elegir antes sería comparar muestras incompletas.
- **El criterio** (`pickWinner`): manda la **tasa de clics**, porque las aperturas las infla Apple Mail. Si nadie hizo clic decide la de apertura, y un empate lo gana A. Los `held` pasan a `queued` con la variante ganadora.
- **El asunto** se elige por variante al armar cada mensaje (`subjectFor`). `held` cuenta como pendiente para cerrar la campaña, y cancelar también lo cancela.
- **La prueba manual** (`POST .../test`) manda las dos versiones.
- **Métricas:** `stats.ab` trae enviados, aperturas y clics por variante.

## Reenvío a quienes no abrieron

`POST .../campaigns/:id/resend-non-openers`, solo sobre una campaña `sent`, arma un **borrador** con el mismo contenido y `resendOfId` apuntando a la original.

- **La audiencia** no sale de las bases: son los destinatarios de la original con envío `sent`/`delivered`, sin apertura ni clic, y que siguen suscriptos (`audience.js` `nonOpenersWhere`). Se calcula **al lanzar**, como toda audiencia.
- **El asunto:** la UI pide cambiarlo, porque es lo que más mueve la apertura en un segundo intento.

## Sección "Email marketing" del informe mensual

`services/monthlyReport/sectionBuilders/email.js`, clave de sección `email`.

- **Se calcula en vivo** desde las campañas lanzadas en el período, sin snapshot mensual: el informe ya congela lo que generó en `dataCache`. No hay historial mes a mes en `history.js`.
- **Qué muestra:** campañas, enviados y tasas de apertura y clic sobre lo enviado. Los deltas contra el período anterior del mismo largo van **en puntos**, no en %. También suscriptos, nuevos y bajas del período, y la lista de campañas con su asunto (el ganador, si hubo A/B).
- **Disponibilidad:** solo si alguna vez salió una campaña.
- **El análisis IA** recibe el mismo recorte.
- **Privacidad:** no se publican emails, contactos, nombres de bases **ni el nombre de la campaña** (es interno: "leads fríos"). El cliente ve el asunto, que es lo que vio su audiencia. Lo fija `tests/unit/emailReportSection.test.js`.

## Alertas en Prioridades

`services/mailing/health.js` `mailingFindings` (puro), enganchado en `marketingPending.service.js` como fuente `mailing` → bucket `mailing`, **solo con el flag `mailing`**. Alerta por:

- configuración `invalid` (alta prioridad, con cuántas campañas esperan);
- campañas en curso con la config sin verificar (alta);
- proveedor con webhooks pero sin conectar (media);
- y, en campañas de los últimos 30 días con al menos 100 enviados, **rebote > 5%** y **quejas > 0,1%** (el umbral que Gmail publica), las dos de prioridad alta.

## Agentes (MCP)

26 tools `mailing_*` (área "Mailing" en `mcp/guide.js`, sección `mailing` de la guía):

- **Lectura:** config sin credenciales, bases, contactos, campañas, métricas y destinatarios.
- **Pie de marca:** `mailing_config_get` trae `brandFooter`; `mailing_campaign_update` acepta el bloque `social` y `showBrandFooter`. La descripción le pide no repetir en un bloque las redes que ya trae el pie. Editar el pie de marca es de una persona (no hay tool de configuración).
- **Borradores:** crear, editar, duplicar, preparar el reenvío, ver el HTML final (`mailing_campaign_preview`), desprogramar y borrar (solo `draft`). Un bloque de texto acepta `{ type: 'text', text }` en texto plano (`render.js` `plainTextDoc`), así el agente no arma JSON de TipTap.
- **Imágenes:** `mailing_image_upload` → `POST /images/direct` (JSON con `contentBase64` o `url`, resuelto por `lib/directUpload.js` con `assertPublicUrl` en cada redirect; mismo chequeo de magic bytes y tope de 5MB que la subida multipart). Los links de la Nube no sirven en un mail porque no son públicos.
- **Lanzar** (`mailing_campaign_launch`, ahora o con `scheduledAt`), **reanudar** y **cancelar** (`mailing_campaign_resume`/`_cancel`): un agente lo hace con el mismo permiso de escritura que una persona del equipo, sin opt-in por proyecto ni por agente (decisión del producto, dic 2026; antes era `HUMAN_ONLY`). El resguardo es el aviso: cuando un agente **lanza o programa**, `services/mailing/agentLaunchNotify.js` crea un `MAILING_LAUNCHED` para el equipo activo del proyecto + el dueño del agente (sin `actorId`, el mensaje nombra al agente y lleva destinatarios o fecha; deep-link a Mailing → Campañas). Best-effort: si el aviso falla, la respuesta no cambia. Reanudar y cancelar no avisan; cuando lanza una persona, tampoco. La guía le pide al agente lanzar solo si el usuario se lo pidió y después de preview + audiencia + prueba.
- **Otras acciones:** audiencia, prueba, pausar, dar de baja (`POST /contacts/unsubscribe`, por email o id, con motivo), corregir nombre y campos (`PATCH /contacts/:id`), crear bases y sumar o sacar contactos existentes (`/contacts/bulk` con `add-to-list`/`remove-from-list`). `mailing_campaign_recipients` devuelve `contactId` para armar segmentos ("los que hicieron clic").
- **Alta de contactos** (`mailing_contacts_add` → `POST /contacts/batch`, hasta 50 por llamada): misma lógica que la importación (`importer.js` `importRows`). Los nuevos entran **suscriptos directo**, sin mail de confirmación (decisión del producto), con `source` y `consentSource` en `'agent'` para que quede quién declaró el consentimiento; un `POST /contacts` suelto de un agente también queda en `'agent'`. Un existente conserva su estado: a quien se dio de baja, rebotó o marcó spam no se lo re-suscribe.
- **Lo que es de una persona** (403 **`HUMAN_ONLY`**, `_shared.js` `rejectAgent`, se chequea en la API y no solo por la ausencia de la tool): importar en masa, CSV o desde Ventas (la vista previa `dryRun` sí); cambiar el email de un contacto o re-suscribirlo; borrar contactos (uno o en masa); borrar una campaña que no sea borrador. Tampoco hay tools de credenciales ni del formulario.

## Archivos

- **Backend:**
  - `services/mailing/` (`render`, `audience`, `schedule`, `dispatcher`, `events`, `config`, `importer`, `optin`, `health`, `providers/` — `resend`, `ses`, `smtp`) y `services/monthlyReport/sectionBuilders/email.js`
  - `controllers/mailing/` (`config`, `contacts`, `campaigns`, `crm`, `images`, `public`, `summary`)
  - migración `mailing_brand_footer`
  - `routes/mailing.routes.js` y `routes/publicMailing.routes.js`
  - `webhooks/mailingResend.webhook.js`, `webhooks/mailingSes.webhook.js` y `lib/snsVerify.js`
  - el cron en `index.js`
- **Frontend:** `components/marketing/mailing/` (`MailingTab`, `CampaignsPanel`, `CampaignEditor`, `BlockEditor`, `MailTextEditor`, `SocialLinksEditor`, `CampaignStats`, `ContactsPanel`, `CsvImportModal`, `MailingConfigPanel`, `MailingSummary`, `CrmImportModal`, `ListFormModal`, `csv.js`, `ui.jsx`), `pages/MailingUnsubscribe.jsx` y `pages/MailingSubscription.jsx`.
- **Tests:**
  - unit: `mailingRender`, `mailingSchedule`, `mailingAudience`, `mailingProviders`, `mailingDispatcher`, `mailingSns`, `mailingCrmFilter`, `mailingAbTest`, `mailingHealth`, `emailReportSection`
  - integración: `tests/integration/mailing.test.js`, `mailingPhase2.test.js` y `mailingPhase3.test.js`
  - frontend: `src/tests/utils/mailingCsv.test.js`
