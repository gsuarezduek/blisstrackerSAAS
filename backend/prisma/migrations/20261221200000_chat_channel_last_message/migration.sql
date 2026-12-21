-- Auditoría 7.4: último mensaje por canal guardado en el canal (lib/chatLastMessage.js).
ALTER TABLE "ChatChannel" ADD COLUMN "lastMessageId" INTEGER;
ALTER TABLE "ChatChannel" ADD COLUMN "lastMessageAt" TIMESTAMP(3);

-- No leídos (id > lastReadMessageId) y último mensaje por canal ordenan por id.
CREATE INDEX "ChatMessage_channelId_id_idx" ON "ChatMessage"("channelId", "id");

-- Backfill: el mensaje de id más alto de cada canal.
UPDATE "ChatChannel" c
SET "lastMessageId" = m."id", "lastMessageAt" = m."createdAt"
FROM (
  SELECT DISTINCT ON ("channelId") "channelId", "id", "createdAt"
  FROM "ChatMessage"
  ORDER BY "channelId", "id" DESC
) m
WHERE m."channelId" = c."id";
