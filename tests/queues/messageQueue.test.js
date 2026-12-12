jest.mock('bullmq', () => ({
  Queue: jest.fn(() => ({ add: jest.fn() })),
  Worker: jest.fn(() => ({ on: jest.fn() })),
}));
jest.mock('../../src/config/redis', () => ({ createRedisConnection: jest.fn(() => ({})) }));
jest.mock('../../src/config/env', () => ({
  ...jest.requireActual('../../src/config/env'),
  messageWorkerConcurrency: 2,
}));
jest.mock('../../src/db/prisma', () => ({
  tenant: { findUnique: jest.fn() },
  messageLog: { create: jest.fn() },
}));
jest.mock('../../src/services/messageFilter', () => ({ shouldSkip: jest.fn() }));
jest.mock('../../src/services/level2Engine', () => ({ runLevel2Engine: jest.fn() }));
jest.mock('../../src/services/replyGenerator', () => ({ resolveOutcome: jest.fn() }));
jest.mock('./../../src/queues/replyQueue', () => ({ enqueueOutgoingReply: jest.fn() }));

const { Worker } = require('bullmq');
const prisma = require('../../src/db/prisma');
const { shouldSkip } = require('../../src/services/messageFilter');
const { runLevel2Engine } = require('../../src/services/level2Engine');
const { resolveOutcome } = require('../../src/services/replyGenerator');
const { startMessageWorker } = require('../../src/queues/messageQueue');

const LID = '187654321098765@lid';
const PN = '6591234567@s.whatsapp.net';
const TENANT = { id: 'tenant-1' };

describe('message worker options', () => {
  it('runs with the configured concurrency', () => {
    startMessageWorker();
    expect(Worker.mock.calls.at(-1)[2]).toEqual(expect.objectContaining({ concurrency: 2 }));
  });
});

function processor() {
  startMessageWorker();
  return Worker.mock.calls.at(-1)[1];
}

const job = {
  data: {
    tenantId: 'tenant-1',
    sessionId: 'session-1',
    remoteJid: LID,
    remoteJidAlt: PN,
    senderName: 'Sam',
    mentionsMe: false,
    messageType: 'text',
    text: 'hi',
    mediaBase64: null,
    messageKey: { id: 'm1' },
  },
};

// The alternate JID must reach the filters (so a BLOCK or reply history under the
// contact's other identity applies) and be stored (so later messages can match it).
describe('incoming-messages worker and the alternate JID', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.tenant.findUnique.mockResolvedValue(TENANT);
    prisma.messageLog.create.mockResolvedValue({ id: 'log-1' });
  });

  it('passes it to the filters', async () => {
    shouldSkip.mockResolvedValue('BLOCKED_CONTACT');
    await processor()(job);
    expect(shouldSkip).toHaveBeenCalledWith(TENANT, LID, { mentionsMe: false, remoteJidAlt: PN });
  });

  it('stores it on a skipped message log', async () => {
    shouldSkip.mockResolvedValue('RATE_LIMITED');
    await processor()(job);
    expect(prisma.messageLog.create.mock.calls[0][0].data).toMatchObject({ remoteJid: LID, remoteJidAlt: PN });
  });

  it('stores it on a classified message log', async () => {
    shouldSkip.mockResolvedValue(null);
    runLevel2Engine.mockResolvedValue({ classification: {} });
    resolveOutcome.mockReturnValue({ status: 'SKIPPED', reply: null });
    await processor()(job);
    expect(prisma.messageLog.create.mock.calls[0][0].data).toMatchObject({ remoteJid: LID, remoteJidAlt: PN });
  });

  it('stores null for jobs queued before this field existed', async () => {
    shouldSkip.mockResolvedValue('RATE_LIMITED');
    const { remoteJidAlt, ...legacy } = job.data;
    await processor()({ data: legacy });
    expect(prisma.messageLog.create.mock.calls[0][0].data.remoteJidAlt).toBeNull();
  });
});

// A message whose AI call fails every retry (Ollama down, timeouts) used to vanish:
// no log row, so the owner never saw it. The worker's 'failed' event now logs it.
describe('incoming-messages worker when a job fails', () => {
  function failedHandler() {
    startMessageWorker();
    const worker = Worker.mock.results.at(-1).value;
    return worker.on.mock.calls.find(([event]) => event === 'failed')[1];
  }

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.messageLog.create.mockResolvedValue({ id: 'log-1' });
  });

  it('logs a message for review when its last attempt fails', async () => {
    await failedHandler()({ ...job, attemptsMade: 3, opts: { attempts: 3 } }, new Error('Ollama down'));

    expect(prisma.messageLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.messageLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        sessionId: 'session-1',
        remoteJid: LID,
        remoteJidAlt: PN,
        rawText: 'hi',
        status: 'FLAGGED_FOR_REVIEW',
      }),
    });
  });

  it('does not log while retries remain', async () => {
    await failedHandler()({ ...job, attemptsMade: 1, opts: { attempts: 3 } }, new Error('Ollama down'));

    expect(prisma.messageLog.create).not.toHaveBeenCalled();
  });

  it('never throws from the failed handler', async () => {
    prisma.messageLog.create.mockRejectedValue(new Error('db down'));

    await expect(
      failedHandler()({ ...job, attemptsMade: 3, opts: { attempts: 3 } }, new Error('Ollama down')),
    ).resolves.toBeUndefined();
  });

  it('ignores a failure event without a job', async () => {
    await expect(failedHandler()(undefined, new Error('stalled'))).resolves.toBeUndefined();
    expect(prisma.messageLog.create).not.toHaveBeenCalled();
  });
});
