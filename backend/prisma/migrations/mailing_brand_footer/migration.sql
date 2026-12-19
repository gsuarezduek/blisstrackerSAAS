-- Pie de marca de Mailing: firma + sitio web + redes por proyecto, que se agrega
-- sola a cada campaña (encima del pie legal). La campaña puede no llevarlo.
ALTER TABLE "MailingConfig" ADD COLUMN "brandFooter" JSONB;
ALTER TABLE "MailingCampaign" ADD COLUMN "showBrandFooter" BOOLEAN NOT NULL DEFAULT true;
