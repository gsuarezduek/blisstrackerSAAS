-- Orígenes de lead personalizados por workspace (Ventas → Configuración → Orígenes).
ALTER TABLE "Workspace" ADD COLUMN "salesCustomOrigins" JSONB NOT NULL DEFAULT '[]';
