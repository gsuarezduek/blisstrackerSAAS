-- Limpieza anual de Contenido: cada enero se avisa y el 1° de febrero se borran
-- los archivos subidos desde Contenido de las piezas de años anteriores (el de la
-- pieza y su copia en la Nube). Ver services/contentRetention.service.js.

ALTER TABLE "ContentPiece" ADD COLUMN "assetsPurgedAt" TIMESTAMP(3);

ALTER TABLE "ProjectFile" ADD COLUMN "fromContent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "sourcePieceId" INTEGER;

CREATE TABLE "ContentRetentionRun" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "noticeSentAt" TIMESTAMP(3) NOT NULL,
    "purgeAfter" TIMESTAMP(3) NOT NULL,
    "reminderSentAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentRetentionRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContentRetentionProject" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "projectId" INTEGER NOT NULL,
    "downloads" JSONB NOT NULL DEFAULT '[]',
    "purgedAt" TIMESTAMP(3),
    "purgedById" INTEGER,
    "purgedByName" TEXT,
    "purgedBytes" BIGINT NOT NULL DEFAULT 0,
    "purgedFiles" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ContentRetentionProject_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ContentRetentionRun_purgedAt_purgeAfter_idx" ON "ContentRetentionRun"("purgedAt", "purgeAfter");
CREATE UNIQUE INDEX "ContentRetentionRun_workspaceId_year_key" ON "ContentRetentionRun"("workspaceId", "year");
CREATE INDEX "ContentRetentionProject_workspaceId_idx" ON "ContentRetentionProject"("workspaceId");
CREATE UNIQUE INDEX "ContentRetentionProject_runId_projectId_key" ON "ContentRetentionProject"("runId", "projectId");
CREATE INDEX "ProjectFile_workspaceId_fromContent_idx" ON "ProjectFile"("workspaceId", "fromContent");

ALTER TABLE "ProjectFile" ADD CONSTRAINT "ProjectFile_sourcePieceId_fkey" FOREIGN KEY ("sourcePieceId") REFERENCES "ContentPiece"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ContentRetentionRun" ADD CONSTRAINT "ContentRetentionRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentRetentionProject" ADD CONSTRAINT "ContentRetentionProject_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ContentRetentionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentRetentionProject" ADD CONSTRAINT "ContentRetentionProject_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: marcar las copias que ya hizo el espejo de Contenido. Hasta ahora no
-- se distinguían de un archivo subido directo a la Nube y vinculado a mano. El
-- espejo crea el archivo y su vínculo a la pieza en el mismo instante y con el
-- mismo usuario, y copia un asset de esa pieza (mismo tamaño y tipo). Un archivo
-- vinculado a mano se vincula después de subirlo, así que no entra. Si el asset
-- original ya se borró de la pieza, la copia no se marca: queda en la Nube
-- (criterio conservador, ante la duda no se borra).
UPDATE "ProjectFile" pf
SET "fromContent" = true, "sourcePieceId" = cpf."pieceId"
FROM "ContentPieceFile" cpf
WHERE cpf."fileId" = pf."id"
  AND pf."type" = 'file'
  AND abs(extract(epoch FROM (cpf."createdAt" - pf."createdAt"))) < 60
  AND cpf."linkedById" IS NOT DISTINCT FROM pf."uploadedById"
  AND EXISTS (
    SELECT 1 FROM "ContentAsset" ca
    WHERE ca."pieceId" = cpf."pieceId"
      AND ca."sizeBytes" = pf."sizeBytes"
      AND ca."mimeType" = pf."mimeType"
      AND ca."createdAt" <= pf."createdAt"
  );
