-- WhatsApp del proyecto en el portal del cliente (Fase 6 de "WhatsApp por proyecto").
-- AlterTable
ALTER TABLE "ClientPortalContact" ADD COLUMN     "whatsappBot" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "whatsappInbox" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ProjectClientPortal" ADD COLUMN     "whatsappEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "WhatsappMessage" ADD COLUMN     "senderPortalContactId" INTEGER;

-- CreateTable
CREATE TABLE "WhatsappBotConfigEvent" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "projectId" INTEGER,
    "kind" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "userId" INTEGER,
    "agentId" INTEGER,
    "agentName" TEXT,
    "portalContactId" INTEGER,
    "actorLabel" TEXT,
    "fields" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappBotConfigEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WhatsappBotConfigEvent_workspaceId_projectId_createdAt_idx" ON "WhatsappBotConfigEvent"("workspaceId", "projectId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsappBotConfigEvent_portalContactId_kind_createdAt_idx" ON "WhatsappBotConfigEvent"("portalContactId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "WhatsappMessage" ADD CONSTRAINT "WhatsappMessage_senderPortalContactId_fkey" FOREIGN KEY ("senderPortalContactId") REFERENCES "ClientPortalContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappBotConfigEvent" ADD CONSTRAINT "WhatsappBotConfigEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappBotConfigEvent" ADD CONSTRAINT "WhatsappBotConfigEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappBotConfigEvent" ADD CONSTRAINT "WhatsappBotConfigEvent_portalContactId_fkey" FOREIGN KEY ("portalContactId") REFERENCES "ClientPortalContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
