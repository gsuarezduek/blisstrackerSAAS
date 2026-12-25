-- WhatsApp por ámbito, segundo deploy (ver 20261225120000_whatsapp_scopes).
-- La conversación pasa a ser única solo por (accountId, phoneE164): un mismo
-- contacto puede hablar con el número de Ventas y con el de un proyecto, o con
-- el número nuevo de Ventas después de cambiarlo. Desde el primer deploy
-- ningún upsert usa la unicidad vieja, así que borrarla no rompe el código en
-- el hueco del deploy. Las búsquedas por workspace usan los otros índices
-- (workspaceId, lastMessageAt / pinnedAt / ...).
DROP INDEX IF EXISTS "WhatsappConversation_workspaceId_phoneE164_key";
