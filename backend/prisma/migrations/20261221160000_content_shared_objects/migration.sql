-- Lo subido desde Contenido se guarda una sola vez en R2: la copia de la Nube
-- apunta al mismo objeto que el asset de la pieza en vez de duplicarlo.
-- `contentAssetId` dice con qué asset lo comparte; los índices por key sirven
-- para preguntar "¿alguien más usa este objeto?" antes de borrarlo de R2
-- (lib/sharedObjects.js). Las copias ya existentes (objetos duplicados) se
-- unifican con scripts/dedupe-content-mirrors.js, que verifica el contenido
-- en R2 antes de tocar nada.

ALTER TABLE "ProjectFile" ADD COLUMN "contentAssetId" INTEGER;

CREATE INDEX "ProjectFile_contentAssetId_idx" ON "ProjectFile"("contentAssetId");
CREATE INDEX "ProjectFile_objectKey_idx" ON "ProjectFile"("objectKey");
CREATE INDEX "ProjectFile_posterKey_idx" ON "ProjectFile"("posterKey");
CREATE INDEX "ContentAsset_objectKey_idx" ON "ContentAsset"("objectKey");
CREATE INDEX "ContentAsset_posterKey_idx" ON "ContentAsset"("posterKey");

ALTER TABLE "ProjectFile" ADD CONSTRAINT "ProjectFile_contentAssetId_fkey" FOREIGN KEY ("contentAssetId") REFERENCES "ContentAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
