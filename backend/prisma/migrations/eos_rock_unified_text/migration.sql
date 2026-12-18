-- Rocas de EOS: "¿Qué incluye esta roca?" (description) y "Notas / Avances" (notes)
-- se unifican en un solo texto enriquecido (HTML) en `description`. Los dos eran texto
-- plano: se escapan y se arman en párrafos (una línea = un párrafo), y las notas quedan
-- debajo con su propio título para no perder la separación.

CREATE OR REPLACE FUNCTION pg_temp.rock_txt_to_html(t TEXT) RETURNS TEXT AS $$
  SELECT CASE
    WHEN t IS NULL OR btrim(t) = '' THEN NULL
    -- Ya viene en HTML (algún agente por MCP pudo haberlo mandado así): se deja tal cual.
    WHEN t ~* '<[a-z][^>]*>' THEN btrim(t)
    ELSE '<p>' || replace(
      replace(replace(replace(btrim(t), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'),
      E'\n', '</p><p>'
    ) || '</p>'
  END
$$ LANGUAGE sql IMMUTABLE;

UPDATE "EOSRock"
SET "description" = NULLIF(
  concat_ws('',
    pg_temp.rock_txt_to_html(replace("description", E'\r', '')),
    CASE WHEN "notes" IS NOT NULL AND btrim("notes") <> ''
      THEN '<h3>Notas / Avances</h3>' || pg_temp.rock_txt_to_html(replace("notes", E'\r', ''))
    END
  ),
  ''
)
WHERE ("description" IS NOT NULL AND btrim("description") <> '')
   OR ("notes" IS NOT NULL AND btrim("notes") <> '');

ALTER TABLE "EOSRock" DROP COLUMN "notes";
