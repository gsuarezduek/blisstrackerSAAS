-- Coexistence: Meta corta la conexión con la API si el celular pasa ~14 días sin
-- abrir la app de WhatsApp Business (account_update PARTNER_REMOVED con
-- PRIMARY_INACTIVITY). Ver services/whatsappAppActivity.service.js y
-- lib/whatsappDisconnect.js.
ALTER TABLE "WhatsappAccount" ADD COLUMN "disconnectReason" TEXT;
ALTER TABLE "WhatsappAccount" ADD COLUMN "coexistence" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WhatsappAccount" ADD COLUMN "lastAppActivityAt" TIMESTAMP(3);
ALTER TABLE "WhatsappAccount" ADD COLUMN "appReminderStage" INTEGER NOT NULL DEFAULT 0;

-- Las cuentas que ya recibieron algún eco de la app usan Coexistence. Su punto de
-- partida es el último mensaje mandado desde la app; sin esto, el primer
-- recordatorio contaría los días desde que se conectaron.
UPDATE "WhatsappAccount" a
SET "coexistence" = true, "lastAppActivityAt" = m.last_at
FROM (
  SELECT c."accountId", MAX(msg."createdAt") AS last_at
  FROM "WhatsappMessage" msg
  JOIN "WhatsappConversation" c ON c.id = msg."conversationId"
  WHERE msg."senderType" = 'app_echo'
  GROUP BY c."accountId"
) m
WHERE m."accountId" = a.id;
