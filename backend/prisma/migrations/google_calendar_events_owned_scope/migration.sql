-- Google Calendar pasa del scope `calendar.events` ("todos tus calendarios") a
-- `calendar.events.owned` ("los calendarios que te pertenecen"): solo usamos el
-- `primary`, y Google pide el scope más acotado que alcance.
--
-- Las conexiones existentes tienen tokens con el scope viejo. Seguirían andando
-- mientras Google no lo revoque, pero preferimos una sola verdad: se marcan
-- `missing_scope` —el mismo estado que deja googleCalendarToken.service#markNeedsReconnect—,
-- así ven el aviso con "Reconectar" (GoogleCalendarReconnectBanner) y el cron deja
-- de sincronizarlas. No se borra ninguna conexión: al reconectar (prompt=consent)
-- el token nuevo trae calendar.events.owned y la fila vuelve a `active`.
--
-- Primero el aviso en la campana (una vez por conexión, igual que markNeedsReconnect),
-- después el cambio de estado. Solo toca las `active`: las ya caídas tienen su aviso.

INSERT INTO "Notification" ("userId", "workspaceId", "type", "message", "read", "createdAt")
SELECT "userId", "workspaceId", 'CALENDAR_CONNECTION',
       'Actualizamos el permiso que BlissTracker le pide a Google Calendar: ahora solo accede a los calendarios que son tuyos. Volvé a conectarlo desde Calendario → Mis calendarios para seguir viendo tus eventos y empujando tus reuniones.',
       false, NOW()
FROM "GoogleCalendarConnection"
WHERE "status" = 'active';

UPDATE "GoogleCalendarConnection"
SET "status" = 'missing_scope', "updatedAt" = NOW()
WHERE "status" = 'active';
