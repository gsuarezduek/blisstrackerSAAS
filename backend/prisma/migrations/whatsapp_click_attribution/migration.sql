-- Atribución del origen de las conversaciones de WhatsApp (ver docs/claude/whatsapp.md).

-- Lead: detalle de la atribución copiado de la conversación.
ALTER TABLE "Lead" ADD COLUMN "originDetail" JSONB;

-- WhatsappAccount: configuración del link de seguimiento.
ALTER TABLE "WhatsappAccount" ADD COLUMN "clickToChatPhone" TEXT;
ALTER TABLE "WhatsappAccount" ADD COLUMN "clickToChatMessage" TEXT;

-- Clics en el link de seguimiento.
CREATE TABLE "WhatsappClick" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmTerm" TEXT,
    "utmContent" TEXT,
    "gclid" TEXT,
    "gbraid" TEXT,
    "wbraid" TEXT,
    "fbclid" TEXT,
    "referrer" TEXT,
    "landingPage" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappClick_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhatsappClick_workspaceId_code_key" ON "WhatsappClick"("workspaceId", "code");
CREATE INDEX "WhatsappClick_workspaceId_createdAt_idx" ON "WhatsappClick"("workspaceId", "createdAt");

ALTER TABLE "WhatsappClick" ADD CONSTRAINT "WhatsappClick_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- WhatsappConversation: origen calculado + detalle + clic vinculado.
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributionOrigin" TEXT;
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributionSource" TEXT;
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributionDetail" JSONB;
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributionClickId" INTEGER;
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributionManual" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WhatsappConversation" ADD COLUMN "attributedAt" TIMESTAMP(3);

CREATE INDEX "WhatsappConversation_workspaceId_attributionOrigin_idx" ON "WhatsappConversation"("workspaceId", "attributionOrigin");

ALTER TABLE "WhatsappConversation" ADD CONSTRAINT "WhatsappConversation_attributionClickId_fkey" FOREIGN KEY ("attributionClickId") REFERENCES "WhatsappClick"("id") ON DELETE SET NULL ON UPDATE CASCADE;
