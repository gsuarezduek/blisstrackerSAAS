-- El cliente deja un mensaje suelto en el hilo de una pieza desde el portal
-- (contentPortal.controller.js#addPortalComment): aviso in-app al equipo.
-- El ADD VALUE va solo: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'CONTENT_CLIENT_COMMENT';
