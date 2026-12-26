-- EOS → Datos: archivar una métrica del Scorecard sin borrar su historial.
ALTER TABLE "ScorecardMetric" ADD COLUMN "archivedAt" TIMESTAMP(3);
