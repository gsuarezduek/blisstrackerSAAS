-- Tarifa legacy de IA: los defaults viejos (0,80 / 4,00) eran de Claude Haiku 3.5.
-- Se corrigen a Haiku 4.5 (1 / 5) solo si nadie los cambió a mano.
UPDATE "PlatformSetting" SET "value" = '{"value": 1}'::jsonb, "updatedAt" = NOW()
  WHERE "key" = 'haikuInputCostPer1M' AND "value" = '{"value": 0.8}'::jsonb;
UPDATE "PlatformSetting" SET "value" = '{"value": 5}'::jsonb, "updatedAt" = NOW()
  WHERE "key" = 'haikuOutputCostPer1M' AND "value" = '{"value": 4}'::jsonb;

-- El costo único por plantilla de WhatsApp pasa a ser la tarifa de marketing
-- (services/whatsappMetaCost.service.js), si estaba cargado.
INSERT INTO "PlatformSetting" ("key", "value", "description", "updatedAt")
  SELECT 'whatsappMarketingRateUsd', "value", '', NOW() FROM "PlatformSetting"
  WHERE "key" = 'whatsappTemplateCostUsd' AND ("value"->>'value')::float > 0
  ON CONFLICT ("key") DO NOTHING;
DELETE FROM "PlatformSetting" WHERE "key" = 'whatsappTemplateCostUsd';
