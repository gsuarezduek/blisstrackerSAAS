-- Cuántos días se descontaron del saldo por cada solicitud de licencia, para que
-- editarla (fechas, tipo o estado) corrija el saldo por la diferencia.
ALTER TABLE "VacationRequest" ADD COLUMN "chargedDays" INTEGER DEFAULT 0;

-- Vacaciones ya aprobadas: lo descontado se reconstruye del ajuste automático que
-- dejó la aprobación (misma descripción que arma vacation.controller.js). Las que
-- no tienen ese rastro (aprobadas desde "Editar", que antes no descontaba, o con
-- fechas cambiadas después) quedan en NULL = "no se sabe": editarlas no toca el saldo.
UPDATE "VacationRequest" SET "chargedDays" = NULL
WHERE "status" = 'approved' AND "type" = 'vacaciones';

UPDATE "VacationRequest" r SET "chargedDays" = (
  SELECT a."prevDays" - a."newDays"
  FROM "VacationAdjustment" a
  WHERE a."workspaceId" = r."workspaceId"
    AND a."userId" = r."userId"
    AND a."description" = 'Descuento automático por licencia aprobada ('
      || r."startDate"
      || CASE WHEN r."startDate" <> r."endDate" THEN ' → ' || r."endDate" ELSE '' END
      || ')'
  ORDER BY a."createdAt" DESC
  LIMIT 1
)
WHERE r."status" = 'approved' AND r."type" = 'vacaciones';
