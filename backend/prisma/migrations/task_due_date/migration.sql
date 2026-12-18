-- Fecha límite real de una tarea ("YYYY-MM-DD" en la zona del workspace), distinta de
-- scheduledFor (fecha de aparición). Ver lib/taskDueDate.js.
ALTER TABLE "Task" ADD COLUMN "dueDate" TEXT;

CREATE INDEX "Task_userId_dueDate_idx" ON "Task"("userId", "dueDate");
