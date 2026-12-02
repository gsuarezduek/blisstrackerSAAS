-- Desconexión y retención de datos de Google (Calendar + YouTube), para cumplir la
-- Google API Services User Data Policy y las YouTube API Services Developer Policies.
-- Ver services/googleRevoke.service.js, services/youtubeRetention.service.js y
-- services/googleDataRetention.service.js.

-- Calendar: la cuenta de Google (para no revocar un acceso que se sigue usando en
-- otro lado) y desde cuándo está caída la conexión (a los 30 días se borra).
ALTER TABLE "GoogleCalendarConnection" ADD COLUMN "accountId" TEXT;
ALTER TABLE "GoogleCalendarConnection" ADD COLUMN "needsReconnectSince" TIMESTAMP(3);

-- Las que ya estaban caídas (incluidas las que la migración
-- google_calendar_events_owned_scope pasó a missing_scope) cuentan desde ahora:
-- tienen 30 días para reconectar.
UPDATE "GoogleCalendarConnection"
SET "needsReconnectSince" = NOW()
WHERE "status" IN ('expired', 'missing_scope');

-- YouTube: último chequeo de que la autorización sigue vigente (cada 30 días como máximo).
ALTER TABLE "ProjectIntegration" ADD COLUMN "lastAuthCheckAt" TIMESTAMP(3);

-- YouTube: borrado programado de los datos de un proyecto.
CREATE TABLE "YouTubeDataPurge" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "projectId" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "accountId" TEXT,
    "accountEmail" TEXT,
    "purgeAfter" TIMESTAMP(3) NOT NULL,
    "remindersSent" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YouTubeDataPurge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "YouTubeDataPurge_projectId_key" ON "YouTubeDataPurge"("projectId");
CREATE INDEX "YouTubeDataPurge_purgeAfter_idx" ON "YouTubeDataPurge"("purgeAfter");
CREATE INDEX "YouTubeDataPurge_workspaceId_idx" ON "YouTubeDataPurge"("workspaceId");

ALTER TABLE "YouTubeDataPurge" ADD CONSTRAINT "YouTubeDataPurge_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "YouTubeDataPurge" ADD CONSTRAINT "YouTubeDataPurge_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
