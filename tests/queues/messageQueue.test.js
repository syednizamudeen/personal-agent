jest.mock('bullmq', () => ({
  Queue: jest.fn(() => ({ add: jest.fn() })),
  Worker: jest.fn(),
}));
jest.mock('../../src/config/redis', () => ({ createRedisConnection: jest.fn(() => ({})) }));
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
