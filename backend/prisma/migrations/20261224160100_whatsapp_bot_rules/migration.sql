-- Horario, retiro al responder una persona y tope mensual del bot de WhatsApp.
ALTER TABLE "WhatsappBotConfig"
  ADD COLUMN "scheduleMode" TEXT NOT NULL DEFAULT 'always',
  ADD COLUMN "schedule" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "outOfHoursMessage" TEXT,
  ADD COLUMN "stopOnHumanReply" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "monthlyCostCapUsd" DECIMAL(10,2),
  ADD COLUMN "capNotifiedMonth" TEXT;

-- Estado del bot en cada conversación: por qué se retiró, cuándo se le
-- devolvió, la indicación del equipo y el último aviso de fuera de horario.
ALTER TABLE "WhatsappConversation"
  ADD COLUMN "botStoppedReason" TEXT,
  ADD COLUMN "botDelegatedAt" TIMESTAMP(3),
  ADD COLUMN "botNote" TEXT,
  ADD COLUMN "outOfHoursNotifiedAt" TIMESTAMP(3);
