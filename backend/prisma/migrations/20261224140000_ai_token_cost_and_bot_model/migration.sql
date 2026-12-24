-- Costo por modelo de cada llamada a Claude (lib/aiModels.js).
ALTER TABLE "AiTokenLog" ADD COLUMN "model" TEXT;
ALTER TABLE "AiTokenLog" ADD COLUMN "cacheReadTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTokenLog" ADD COLUMN "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTokenLog" ADD COLUMN "projectId" INTEGER;
ALTER TABLE "AiTokenLog" ADD COLUMN "costUsd" DECIMAL(12,6);
CREATE INDEX "AiTokenLog_workspaceId_service_createdAt_idx" ON "AiTokenLog"("workspaceId", "service", "createdAt");

-- Modelo del bot de WhatsApp: las configs que ya existen siguen en Haiku 4.5
-- (el modelo que usaban), las nuevas arrancan en Haiku 5.5.
ALTER TABLE "WhatsappBotConfig" ADD COLUMN "model" TEXT NOT NULL DEFAULT 'haiku-4-5';
ALTER TABLE "WhatsappBotConfig" ALTER COLUMN "model" SET DEFAULT 'haiku-5-5';

-- Categoría de la plantilla enviada, para estimar lo que cobra Meta.
ALTER TABLE "WhatsappMessage" ADD COLUMN "templateCategory" TEXT;
