-- Recordatorio de abrir la app de WhatsApp Business en un número con Coexistence.
-- Ver services/whatsappAppActivity.service.js.
-- El ADD VALUE va solo: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'WHATSAPP_APP_INACTIVE';
