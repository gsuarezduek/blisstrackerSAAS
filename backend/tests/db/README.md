# Tests contra Postgres real (`npm run test:db`)

La suite normal (`npm test`) mockea Prisma: rápida, pero no ve lo que solo pasa en
una base de verdad. Esta suite (auditoría 9.3) cubre eso:

- los **índices parciales** que viven solo en el SQL de las migraciones
  (`one_active_task_per_user`, `one_open_session_per_task`);
- **carreras** entre pedidos simultáneos: el reclamo de eventos de Stripe y la clave
  de idempotencia de las facturas;
- el **`omit` global** de `User.password`/`totpSecret`, la búsqueda sin tildes con
  ILIKE real y la clave única de `JobRun`;
- el **aislamiento** entre workspaces y de proyectos privados por las rutas reales.

## Correrla

```bash
createdb team_tracker_test   # una vez
TEST_DATABASE_URL=postgresql://<usuario>@localhost:5432/team_tracker_test npm run test:db
```

**La base se BORRA entera en cada corrida**, por eso la URL tiene que apuntar a una
base cuyo nombre termine en `_test` (`testDatabaseUrl.js` se niega si no). En CI la
corre el job `backend-db` con un servicio Postgres.

## Cómo se arma la base

`globalSetup.js`: `prisma db push --force-reset` (el schema tal cual
`schema.prisma`) y después `scripts/apply-partial-indexes.js` (los índices parciales
de las migraciones). **No** `prisma migrate deploy`: la cadena de migraciones no
corre desde una base vacía (~100 carpetas sin prefijo de fecha se aplican al final).

Cada archivo vacía las tablas en su `beforeEach` (`helpers.resetDb`) y siembra solo
lo que necesita con las factories de `helpers.js`. Los archivos corren de a uno.

## Agregar un test

Usar las factories (`workspace`, `member`, `project`, `task`) y `as(user, ws)` para los
headers de un pedido autenticado. Va acá solo lo que el mock no puede probar; el
resto, en `tests/unit` o `tests/integration`.
