# Deploy

> Se movió desde `CLAUDE.md` para que no se cargue en todas las sesiones. Leelo cuando la tarea toque este tema.

- **Backend:** Railway (auto-runs `npm run db:migrate` on deploy; seed must be run manually once). Required env vars: `DATABASE_URL`, `JWT_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `APP_DOMAIN`, `GOOGLE_CLIENT_ID`, `ANTHROPIC_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`, `GOOGLE_CLIENT_SECRET`, `ENCRYPTION_KEY`, `BACKEND_URL`, `PAGESPEED_API_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_ADS_APP_ID`, `META_ADS_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `APIFY_API_TOKEN` (opcional — habilita el scraping de RRSS), `R2_ACCOUNT_ID` + `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` + `R2_BUCKET` + `R2_PUBLIC_BASE` (opcionales — habilitan object storage Cloudflare R2 para las imágenes sociales; sin ellas se guardan como bytes en la DB), `GIPHY_API_KEY` (opcional — habilita el envío de GIFs en el Chat interno; sin ella, el resto del chat funciona igual).
- **PDF de informes (Chromium):** el backend corre `@sparticuz/chromium` (~60 MB) + `puppeteer-core` para `GET .../reports/:month/pdf`. Las dos van alineadas (`puppeteer-core` 26 espera Chrome 160; `@sparticuz/chromium` 158): al subir una, subir la otra. Necesita **Node ≥ 22.17** (lo pide `@sparticuz/chromium` 158; `puppeteer-core` 26 es ESM-only y se carga con `require`, que necesita ≥ 22.12 — Railway corre 22.24) y memoria libre para Chromium (~300–500 MB por render, uno a la vez). La primera llamada tras un deploy extrae el binario a `/tmp` (unos segundos extra). El contenedor necesita salida a internet (fuentes de Google, emoji de jsDelivr y la propia SPA en Vercel).
- **CI (GitHub Actions, `.github/workflows/ci.yml`):** en cada push y PR a `main` corre, en paralelo, los tests del backend, tests + build de la app y tests + build del sitio público, con Node 22 (el default de Railpack; Railway no tiene versión fijada). Railway tiene `checkSuites: false`: hasta que el dueño active "Wait for CI", un deploy sale aunque el CI esté rojo. **Job `backend-db` (auditoría 9.3):** la suite de `backend/tests/db/` contra un servicio Postgres 16. La base sale de `prisma db push` + `scripts/apply-partial-indexes.js`, no de `migrate deploy`, porque la cadena de migraciones no corre desde una base vacía. **Lint (auditoría 9.4):** los jobs `backend` y `frontend` corren `npm run lint` antes de los tests: ESLint (`backend/eslint.config.js`, `frontend/eslint.config.mjs`) con pocas reglas. `no-undef` y `react-hooks/rules-of-hooks` son error; `no-unused-vars` y `react-hooks/exhaustive-deps` son aviso, con un tope en `--max-warnings` (79 backend, 113 frontend al 26/12/2026) que solo baja: quien limpia avisos baja el número en el `package.json`, y un aviso nuevo por encima del tope pone el CI en rojo. `web/` no tiene lint todavía.
- **Proceso del backend (`src/lib/processHandlers.js`, desde 12/2026):** una promesa rechazada sin `catch` se loguea como `[process] unhandledRejection` y el proceso **sigue** (antes Node tiraba abajo el backend entero). Una excepción no capturada se loguea como `[process] uncaughtException` y dispara el mismo cierre ordenado que SIGTERM, pero con código de salida 1 para que Railway reinicie. Buscar esas dos etiquetas en los logs de Railway.
- **Cierre ordenado (`src/lib/gracefulShutdown.js`, auditoría 8.1):** con SIGTERM (cada deploy) o una excepción no capturada, el proceso: deja de tomar crons (`stopAcceptingCrons` + `task.stop()` de node-cron), guarda los documentos de Hocuspocus y corta sus conexiones, cierra Socket.IO (`closeSocketServer`), cierra el HTTP (primero las conexiones ociosas), suelta todas sus leases de `CronLock` (`releaseAllLeases`, así la instancia nueva no espera que venzan) y desconecta Prisma. Cada paso tiene 5 s de tope y la falla de uno no frena al resto; tope total 15 s. Antes se esperaba a `server.close()`, que no terminaba con un websocket abierto: el proceso moría por timeout sin guardar los documentos. Probado en local con un websocket de Socket.IO y otro de `/collab` abiertos: cierra en ~50 ms. Tests: `tests/unit/gracefulShutdown.test.js`.
- **Health checks (auditoría 9.2):** `/api/health` es estático y es el **healthcheck de Railway**. Así tiene que quedar: si mirara la base, una caída de la base haría que Railway reinicie el backend en cadena, sin arreglar nada y cortando lo que sí anda. `/api/health/ready` (`lib/healthReady.js`) corre un `SELECT 1` con tope de 3 s y responde 503 si la base no contesta. Es para un **monitoreo externo de disponibilidad** (UptimeRobot, Better Stack o el uptime de Sentry). Tiene su propio límite de 60 por minuto y no da detalles del error. Configurar ese monitor es tarea manual.
- **Monitoreo de errores — Sentry (auditoría 9.1, dic 2026):** backend `lib/monitoring.js`, app `src/lib/monitoring.js`. **Apagado mientras no estén `SENTRY_DSN` (Railway) y `VITE_SENTRY_DSN` (Vercel)**: sin DSN no se carga el SDK. Qué se reporta: los 5xx del manejador de errores de `app.js` (los 4xx no), un cron que lanza (`runCron`, tag `cron`), `uncaughtException`/`unhandledRejection` (desde `processHandlers.js`: las integraciones del SDK para esos dos eventos están apagadas porque cambian cómo termina el proceso), y en el front los errores no atrapados y lo que toma el `ErrorBoundary`. **Sin datos personales:** `sendDefaultPii: false`, y todo evento pasa por `monitoringScrub.js` (uno en cada lado, mismos casos). Del request queda solo el método y la URL sin query; del usuario, solo el id. Se tachan emails, JWTs, `Bearer` y claves como password/token/email/cuit, y se descartan las variables locales de los frames. Sin tracing, sin replay y sin OpenTelemetry. El release es el commit (`RAILWAY_GIT_COMMIT_SHA` / `VERCEL_GIT_COMMIT_SHA`). En el front, el SDK va en un chunk aparte (~33 KB gzip) que solo se baja con DSN. La CSP Report-Only ya permite `*.ingest.sentry.io` y `*.ingest.us.sentry.io`. El cierre ordenado manda lo pendiente como último paso. Tests: `tests/unit/monitoring.test.js` y `frontend/src/tests/lib/monitoring.test.js`.
- **Scripts de utilidad:** `backend/scripts/` — scripts de uso único para operaciones directas en DB (ej: `insert-meta-ads-token.js`, `create-test-user.js`). Ejecutar con `DATABASE_URL=... ENCRYPTION_KEY=... node scripts/<nombre>.js`.
- **Frontend: DOS proyectos de Vercel sobre el mismo repo**, con *Root Directory* distinto. Detalle de cada uno en `web/VERCEL.md` y `frontend/VERCEL.md`; el por qué de la separación, en `sitio-publico.md`.

  | Proyecto | Root | Dominios | Qué sirve |
  |---|---|---|---|
  | sitio público | `/web` | `blisstracker.app` (canónico) + `www.blisstracker.app` | Landing, precios, soluciones, blog, legales. Next.js App Router con SSR/ISR. |
  | app | `/frontend` | `app.blisstracker.app` + `*.blisstracker.app` | Login central, registro y los workspaces de las agencias (incluido `/superadmin`). SPA. |

  **`www` y `app` se asignan explícitamente**, aunque el wildcard del proyecto de la app
  los matchearía: en Vercel un dominio exacto le gana al wildcard, también entre
  proyectos distintos. Verificar esa asignación **antes** de mover el DNS.

  El `vercel.json` de la app mantiene el rewrite `/report/:token` → `api/report-og.js`
  (Open Graph dinámico por informe) y agrega `X-Robots-Tag: noindex` para todo más los
  301 de las URLs públicas viejas. El del sitio público no existe: las dos redirecciones
  las hace `web/proxy.js` para poder emitir **301** (Vercel y `redirects()` de Next
  emiten 308).

  Env vars de la app: `VITE_API_URL`, `VITE_GOOGLE_CLIENT_ID`. `VITE_API_URL` debe estar
  disponible también en **runtime de Functions** (no solo en build) porque
  `api/report-og.js` la usa para pegarle al backend — en Vercel las env vars aplican a
  Build + Functions salvo que se restrinja el scope; verificar que no esté limitada solo
  a Build. Env vars del sitio público: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`,
  `NEXT_PUBLIC_APP_URL` y `REVALIDATE_SECRET` (ver `env-vars.md`).
- **DNS (Cloudflare):** `A blisstracker.app → Vercel` + `A *.blisstracker.app → Vercel` (wildcard requires Vercel Pro). `www` y `app` entran por el wildcard; lo que decide a qué proyecto va cada uno es la asignación en Vercel, no el DNS.
- **Orden del cutover:** (1) verificar `app.blisstracker.app` en el proyecto de la app; (2) desplegar el sitio público y revisarlo en su URL de Vercel; (3) asignarle `blisstracker.app` y `www`, **quitando** el redirect apex→www que hoy devuelve 307; (4) desplegar la app y el backend con las env nuevas; (5) reenviar el sitemap en Search Console.
- **Backend CORS:** `app.js` allows `*.blisstracker.app` via regex — do not hardcode a single origin.
- **Stripe webhook:** must point to `https://<railway-backend-url>/api/billing/webhook`. Events: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_succeeded`, `invoice.payment_failed`. Accepts all events — unhandled ones are silently ignored. Un evento que falla responde 500 y Stripe lo reintenta: los fallos se ven en el dashboard de Stripe (endpoint → intentos) y en los logs de Railway como `[Stripe Webhook] Error procesando`. Detalle en `billing-admin.md`.
- **`bliss` workspace:** permanently exempt from billing. Set `status = 'active'` via SuperAdmin → Workspaces. No Stripe subscription ever created; cron and webhooks never affect it.

## Headers de seguridad de la app (`frontend/vercel.json`)

Desde la auditoría 2026-12 (fase 2.5) la app manda:
- **Obligatorios:** `Content-Security-Policy: frame-ancestors 'none'` + `X-Frame-Options: DENY` (nadie la embebe en un iframe), `X-Content-Type-Options: nosniff` y `Referrer-Policy: strict-origin-when-cross-origin`.
- **`Content-Security-Policy-Report-Only`:** la política completa, que todavía no bloquea nada. Orígenes que permite:
  - el backend de Railway, por HTTP y `wss` (Socket.IO);
  - R2 (`*.r2.cloudflarestorage.com` para subidas y vistas previas firmadas, `cdn.blisstracker.app` para el bucket público);
  - Google (login con `accounts.google.com/gsi`, Fuentes, embebidos de Drive y YouTube);
  - el CDN de twemoji (`cdn.jsdelivr.net`).
  Las imágenes y los videos aceptan cualquier `https:`, porque llegan de los CDN de las redes sociales.
- **Reportes:** las violaciones van a `POST /api/csp-report` (`backend/src/lib/cspReport.js`, sin auth y con su propio limitador). Se registran como una línea `[CSP] ...` en los logs de Railway, sin la query string de la URL (puede llevar tokens).
- **Para pasar a obligatoria:** cuando pasen unos días sin líneas `[CSP]` que no se expliquen, renombrar el header a `Content-Security-Policy` en un commit aparte. Si cambia el dominio del backend o se suma un servicio externo, hay que actualizar `connect-src` o `frame-src` antes.
- El modo oscuro inicial se aplica desde `public/theme-init.js` y no inline: así `script-src` no necesita `'unsafe-inline'`.

