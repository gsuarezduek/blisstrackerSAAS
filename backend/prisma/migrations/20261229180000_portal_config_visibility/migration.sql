-- Configuración del portal del cliente: cada cosa que ve el cliente con su propio interruptor.
-- `showMeetings` prometía "fecha y título, sin notas" pero también publicaba el historial con
-- notas y pendientes; los Briefs se veían siempre, sin forma de ocultarlos.
-- AlterTable
ALTER TABLE "ProjectClientPortal" ADD COLUMN     "showBriefs" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "showMeetingHistory" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: los portales que ya existen siguen mostrando exactamente lo mismo.
UPDATE "ProjectClientPortal" SET "showBriefs" = true, "showMeetingHistory" = "showMeetings";
