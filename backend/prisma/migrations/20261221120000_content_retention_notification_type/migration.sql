-- Aviso de la limpieza anual de Contenido. Ver services/contentRetention.service.js.
-- El ADD VALUE va solo: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'CONTENT_RETENTION';
