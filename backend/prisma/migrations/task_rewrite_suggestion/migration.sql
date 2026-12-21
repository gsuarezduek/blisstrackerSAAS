-- Coach GTD: sugerencias para reformular tareas vagas, atadas a la tarea (una por tarea).
CREATE TABLE "TaskRewriteSuggestion" (
    "id" SERIAL NOT NULL,
    "taskId" INTEGER NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "original" TEXT NOT NULL,
    "suggestion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "TaskRewriteSuggestion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TaskRewriteSuggestion_taskId_key" ON "TaskRewriteSuggestion"("taskId");
CREATE INDEX "TaskRewriteSuggestion_userId_workspaceId_status_idx" ON "TaskRewriteSuggestion"("userId", "workspaceId", "status");

ALTER TABLE "TaskRewriteSuggestion" ADD CONSTRAINT "TaskRewriteSuggestion_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskRewriteSuggestion" ADD CONSTRAINT "TaskRewriteSuggestion_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskRewriteSuggestion" ADD CONSTRAINT "TaskRewriteSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
