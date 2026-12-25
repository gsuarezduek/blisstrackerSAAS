-- WhatsApp por proyecto (Fase 4): interruptor por proyecto del módulo
-- `whatsapp_proyectos`. Apagado en todos los proyectos que ya existen.
ALTER TABLE "Project" ADD COLUMN "whatsappEnabled" BOOLEAN NOT NULL DEFAULT false;
