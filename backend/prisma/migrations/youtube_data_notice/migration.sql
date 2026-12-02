-- Aviso a los admins cuando los datos de YouTube de un proyecto tienen fecha de
-- borrado (conexión caída o datos sin integración). Ver services/youtubeRetention.service.js.
-- El ADD VALUE va solo: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'YOUTUBE_DATA';
