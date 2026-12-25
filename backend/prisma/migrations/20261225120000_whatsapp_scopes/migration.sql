-- WhatsApp por ámbito (Fase 3 del plan de WhatsApp por proyecto): Ventas
-- (projectId NULL) o un proyecto. Primer deploy de dos: la conversación pasa a
-- ser única por (accountId, phoneE164) SIN sacar todavía la unicidad por
-- (workspaceId, phoneE164) — los datos cumplen las dos, y así el código viejo
-- sigue funcionando durante el hueco del deploy. La vieja se borra en el
-- segundo deploy.

-- Cuentas: ámbito y resolución del webhook por phoneNumberId.
ALTER TABLE "WhatsappAccount" ADD COLUMN "projectId" INTEGER;
ALTER TABLE "WhatsappAccount" ADD CONSTRAINT "WhatsappAccount_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "WhatsappAccount_projectId_idx" ON "WhatsappAccount"("projectId");
-- Dos números del mismo WABA tienen que poder convivir.
DROP INDEX "WhatsappAccount_wabaId_key";
CREATE INDEX "WhatsappAccount_wabaId_idx" ON "WhatsappAccount"("wabaId");
CREATE INDEX "WhatsappAccount_phoneNumberId_idx" ON "WhatsappAccount"("phoneNumberId");

-- Conversaciones: única por número del negocio + contacto.
CREATE UNIQUE INDEX "WhatsappConversation_accountId_phoneE164_key" ON "WhatsappConversation"("accountId", "phoneE164");
ALTER TABLE "WhatsappConversation" ADD COLUMN "botInsights" JSONB;

-- Config del bot: una por proyecto y una de Ventas por workspace.
ALTER TABLE "WhatsappBotConfig" ADD COLUMN "projectId" INTEGER;
ALTER TABLE "WhatsappBotConfig" ADD CONSTRAINT "WhatsappBotConfig_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "WhatsappBotConfig_projectId_key" ON "WhatsappBotConfig"("projectId");
-- La de Ventas primero (sigue habiendo a lo sumo una por workspace), después se
-- suelta la unicidad por workspace.
CREATE UNIQUE INDEX "whatsapp_bot_config_one_sales_per_workspace" ON "WhatsappBotConfig"("workspaceId") WHERE "projectId" IS NULL;
DROP INDEX "WhatsappBotConfig_workspaceId_key";
CREATE INDEX "WhatsappBotConfig_workspaceId_idx" ON "WhatsappBotConfig"("workspaceId");

-- Base de conocimiento y escalamientos del bot: del ámbito.
ALTER TABLE "WhatsappBotDocument" ADD COLUMN "projectId" INTEGER;
ALTER TABLE "WhatsappBotDocument" ADD CONSTRAINT "WhatsappBotDocument_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "WhatsappBotDocument_workspaceId_idx";
CREATE INDEX "WhatsappBotDocument_workspaceId_projectId_idx" ON "WhatsappBotDocument"("workspaceId", "projectId");

ALTER TABLE "WhatsappBotEscalation" ADD COLUMN "projectId" INTEGER;
ALTER TABLE "WhatsappBotEscalation" ADD CONSTRAINT "WhatsappBotEscalation_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "WhatsappBotEscalation_projectId_createdAt_idx" ON "WhatsappBotEscalation"("projectId", "createdAt");
