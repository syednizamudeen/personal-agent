-- Baileys 7 may address one direct-chat contact by phone-number JID or by an unrelated
-- @lid JID. Store the alternate JID when known so rate/burst limits can match a
-- contact's history under either identity. Nullable: older rows and messages that
-- arrive without an alternate simply have none.
ALTER TABLE "message_logs" ADD COLUMN "remoteJidAlt" TEXT;

CREATE INDEX "message_logs_tenantId_remoteJidAlt_idx" ON "message_logs"("tenantId", "remoteJidAlt");
