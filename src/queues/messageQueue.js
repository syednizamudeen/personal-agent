const { Queue, Worker } = require('bullmq');
const { createRedisConnection } = require('../config/redis');
const prisma = require('../db/prisma');
const logger = require('../config/logger');
const { messageWorkerConcurrency } = require('../config/env');
const { runLevel2Engine } = require('../services/level2Engine');
const { resolveOutcome } = require('../services/replyGenerator');
const { shouldSkip } = require('../services/messageFilter');
const { enqueueOutgoingReply } = require('./replyQueue');

const QUEUE_NAME = 'incoming-messages-queue';

const messageQueue = new Queue(QUEUE_NAME, { connection: createRedisConnection() });

async function enqueueIncomingMessage(payload) {
  await messageQueue.add('process-message', payload, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  });
}

// The MessageLog fields that come straight from the queued message.
function messageFields(data) {
  return {
    tenantId: data.tenantId,
    sessionId: data.sessionId,
    remoteJid: data.remoteJid,
    // Absent on jobs queued before Baileys 7; null means "no alternate known".
    remoteJidAlt: data.remoteJidAlt || null,
    senderName: data.senderName,
    mentionsMe: Boolean(data.mentionsMe),
    messageType: data.messageType,
    rawText: data.text,
    mediaBase64: data.messageType === 'image' ? data.mediaBase64 : null,
  };
}

/**
 * Runs when a job throws. Once its last retry has failed (Ollama down, a timeout),
 * the message is logged FLAGGED_FOR_REVIEW so the owner still sees it. This runs in
 * an event listener, where a thrown error would crash the whole process, so it never
 * throws.
 */
async function logFinalFailure(job, err) {
  try {
    if (!job || job.attemptsMade < (job.opts?.attempts ?? 1)) return;
    logger.error({ tenantId: job.data.tenantId, err: err?.message }, 'Message failed every attempt; flagged for review');
    await prisma.messageLog.create({ data: { ...messageFields(job.data), status: 'FLAGGED_FOR_REVIEW' } });
  } catch (logErr) {
    logger.error({ err: logErr.message }, 'Could not log a failed message');
  }
}

function startMessageWorker() {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const { tenantId, remoteJid, senderName, mentionsMe, text, mediaBase64, messageKey } = job.data;
      const { remoteJidAlt } = messageFields(job.data);

      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      if (!tenant) {
        logger.warn({ tenantId }, 'Tenant not found, dropping message');
        return;
      }

      const skipReason = await shouldSkip(tenant, remoteJid, { mentionsMe, remoteJidAlt });
      if (skipReason) {
        logger.info({ tenantId, remoteJid, skipReason }, 'Message skipped before classification');
        await prisma.messageLog.create({ data: { ...messageFields(job.data), status: 'SKIPPED' } });
        return;
      }

      const level2Result = await runLevel2Engine({
        tenantId,
        tenant,
        senderName,
        text,
        imageBase64: mediaBase64,
      });
      const outcome = resolveOutcome(level2Result, tenant);
      const classification = level2Result.classification || {};

      const log = await prisma.messageLog.create({
        data: {
          ...messageFields(job.data),
          isGreetingOrWish: classification.isGreetingOrWish ?? null,
          isForwardedContent: classification.isForwardedContent ?? null,
          confidenceScore: classification.confidenceScore ?? null,
          detectedLanguage: classification.detectedLanguage ?? null,
          suggestedReply: outcome.reply,
          finalReply: outcome.status === 'AUTO_REPLIED' ? outcome.reply : null,
          matchedRuleId: level2Result.ruleId ?? null,
          status: outcome.status,
        },
      });

      if (outcome.status === 'AUTO_REPLIED' && outcome.reply) {
        await enqueueOutgoingReply({
          tenantId,
          remoteJid,
          messageKey,
          replyText: outcome.reply,
          messageLogId: log.id,
        });
      }
    },
    { connection: createRedisConnection(), concurrency: messageWorkerConcurrency }
  );
  worker.on('failed', logFinalFailure);
  return worker;
}

module.exports = { messageQueue, enqueueIncomingMessage, startMessageWorker };
