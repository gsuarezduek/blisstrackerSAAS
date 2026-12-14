-- Cómo se cuentan los días de vacaciones al descontarlos del saldo:
-- false (default) = días hábiles (lun-vie), como hasta ahora; true = días corridos.
ALTER TABLE "Workspace" ADD COLUMN "vacationCalendarDays" BOOLEAN NOT NULL DEFAULT false;
