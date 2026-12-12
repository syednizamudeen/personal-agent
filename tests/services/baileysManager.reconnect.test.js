jest.mock('../../src/db/prisma', () => ({
  whatsAppSession: {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
  tenant: {
    findUnique: jest.fn(),
  },
}));
jest.mock('@whiskeysockets/baileys', () => ({
  default: jest.fn(),
  // Real Baileys values, so close-code handling is exercised as in production.
  DisconnectReason: { loggedOut: 401, forbidden: 403, multideviceMismatch: 411, connectionClosed: 428, connectionReplaced: 440 },
  downloadMediaMessage: jest.fn(),
}));
jest.mock('../../src/config/redis', () => ({
  createRedisConnection: jest.fn(() => ({})),
}));
jest.mock('../../src/services/redisAuthState', () => ({
  useRedisAuthState: jest.fn().mockResolvedValue({
    state: {},
    saveCreds: jest.fn(),
  }),
  clearAuthState: jest.fn(),
}));
jest.mock('../../src/services/emailService', () => ({
  sendDisconnectAlertEmail: jest.fn(),
}));
jest.mock('../../src/queues/messageQueue', () => ({
  enqueueIncomingMessage: jest.fn(),
}));

const makeWASocket = require('@whiskeysockets/baileys').default;
const { Boom } = require('@hapi/boom');
const prisma = require('../../src/db/prisma');
const { sendDisconnectAlertEmail } = require('../../src/services/emailService');

describe('reconnectSession', () => {
  beforeEach(() => jest.clearAllMocks());

  it('flips the session back to PENDING_QR and starts a new socket', async () => {
    makeWASocket.mockReturnValue({
      ev: { on: jest.fn() },
    });
    const { reconnectSession } = require('../../src/services/baileysManager');
    await reconnectSession('tenant-1', 'session-1');

    expect(prisma.whatsAppSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { status: 'PENDING_QR', qrCode: null },
    });
    expect(makeWASocket).toHaveBeenCalled();
  });
});

// Regression: a second session started for a tenant that already had one produced two
// Baileys sockets sharing tenant-scoped credentials. Each close handler reconnected its
// own socket, which knocked the other offline — 344 reconnect loops in 25 minutes live,
// and the tenant's real WhatsApp connection never came back up.
describe('one socket per tenant', () => {
  // No jest.resetModules() here: the module-level activeSockets Map is the thing under
  // test, so we clear it directly and keep the same mock instances the file captured.
  beforeEach(() => {
    jest.clearAllMocks();
    const { activeSockets } = require('../../src/services/baileysManager');
    activeSockets.clear();
    prisma.whatsAppSession.updateMany.mockResolvedValue({ count: 1 });
  });

  function makeFakeSocket() {
    const handlers = {};
    return {
      sock: { ev: { on: (event, fn) => (handlers[event] = fn) }, end: jest.fn() },
      fire: (event, payload) => handlers[event](payload),
    };
  }

  it('ends the previous socket when a tenant starts another session', async () => {
    const first = makeFakeSocket();
    const second = makeFakeSocket();
    makeWASocket.mockReturnValueOnce(first.sock).mockReturnValueOnce(second.sock);

    const { startSession, activeSockets } = require('../../src/services/baileysManager');
    await startSession('tenant-1', 'session-1');
    await startSession('tenant-1', 'session-2');

    expect(first.sock.end).toHaveBeenCalled();
    expect(activeSockets.get('tenant-1')).toBe(second.sock);
  });

  it('does not reconnect a superseded socket when it closes', async () => {
    const first = makeFakeSocket();
    const second = makeFakeSocket();
    makeWASocket.mockReturnValueOnce(first.sock).mockReturnValueOnce(second.sock);

    const { startSession, activeSockets } = require('../../src/services/baileysManager');
    await startSession('tenant-1', 'session-1');
    await startSession('tenant-1', 'session-2');
    makeWASocket.mockClear();

    // The displaced socket closes, as it will right after being ended.
    await first.fire('connection.update', { connection: 'close', lastDisconnect: { error: new Error('gone') } });

    expect(makeWASocket).not.toHaveBeenCalled(); // no resurrection
    expect(activeSockets.get('tenant-1')).toBe(second.sock); // live socket untouched
  });

  // Baileys 7.2 reports `<conflict type="replaced">` as 440: another client took over the
  // same credentials (e.g. a second app instance). Reconnecting would kick that client,
  // which kicks us back — the same endless fight as two sockets in one process. 403 and
  // 411 are likewise fatal per Baileys' own defaultReconnectPolicy.
  it.each([
    ['connectionReplaced', 440],
    ['forbidden', 403],
    ['multideviceMismatch', 411],
  ])('does not reconnect after a fatal %s (%i) close, and alerts the tenant', async (_name, statusCode) => {
    const live = makeFakeSocket();
    makeWASocket.mockReturnValueOnce(live.sock);
    prisma.whatsAppSession.findUnique.mockResolvedValue({ id: 'session-1', disconnectNotifiedAt: null });
    prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', name: 'Acme', loginEmail: 'ops@acme.test' });

    const { startSession, activeSockets } = require('../../src/services/baileysManager');
    await startSession('tenant-1', 'session-1');
    makeWASocket.mockClear();

    await live.fire('connection.update', {
      connection: 'close',
      lastDisconnect: { error: new Boom('closed', { statusCode }) },
    });

    expect(makeWASocket).not.toHaveBeenCalled();
    expect(activeSockets.has('tenant-1')).toBe(false);
    expect(prisma.whatsAppSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { status: 'DISCONNECTED' },
    });
    expect(sendDisconnectAlertEmail).toHaveBeenCalledWith('ops@acme.test', 'Acme');
  });

  it('still reconnects after a transient close (connectionClosed 428)', async () => {
    const live = makeFakeSocket();
    makeWASocket.mockReturnValueOnce(live.sock).mockReturnValueOnce(makeFakeSocket().sock);
    prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', name: 'Acme' });

    const { startSession } = require('../../src/services/baileysManager');
    await startSession('tenant-1', 'session-1');
    makeWASocket.mockClear();

    await live.fire('connection.update', {
      connection: 'close',
      lastDisconnect: { error: new Boom('closed', { statusCode: 428 }) },
    });

    expect(makeWASocket).toHaveBeenCalledTimes(1);
    expect(sendDisconnectAlertEmail).not.toHaveBeenCalled();
  });

  it('resumes DISCONNECTED sessions on boot but never LOGGED_OUT ones', async () => {
    prisma.whatsAppSession.findMany.mockResolvedValue([]);
    makeWASocket.mockReturnValue(makeFakeSocket().sock);

    const { resumeActiveSessions } = require('../../src/services/baileysManager');
    await resumeActiveSessions();

    const { where } = prisma.whatsAppSession.findMany.mock.calls[0][0];
    expect(where.status.in).toContain('DISCONNECTED');
    expect(where.status.in).not.toContain('LOGGED_OUT'); // creds are cleared; needs a human
  });

  it('resumes only the newest session per tenant on boot', async () => {
    prisma.whatsAppSession.findMany.mockResolvedValue([
      { id: 'newer', tenantId: 'tenant-1', status: 'CONNECTED' },
      { id: 'older', tenantId: 'tenant-1', status: 'CONNECTED' },
      { id: 'other', tenantId: 'tenant-2', status: 'PENDING_QR' },
    ]);
    makeWASocket.mockReturnValue(makeFakeSocket().sock);

    const { resumeActiveSessions } = require('../../src/services/baileysManager');
    await resumeActiveSessions();
    await new Promise((resolve) => setImmediate(resolve));

    expect(prisma.whatsAppSession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'desc' } })
    );
    expect(makeWASocket).toHaveBeenCalledTimes(2); // one per tenant, not three
  });
});

describe('notifyDisconnectIfNeeded', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does not send email when disconnectNotifiedAt is already set', async () => {
    prisma.whatsAppSession.findUnique.mockResolvedValue({
      id: 'session-1',
      disconnectNotifiedAt: new Date('2025-01-01'),
    });

    const { notifyDisconnectIfNeeded } = require('../../src/services/baileysManager');
    await notifyDisconnectIfNeeded('tenant-1', 'session-1');

    expect(sendDisconnectAlertEmail).not.toHaveBeenCalled();
    expect(prisma.whatsAppSession.updateMany).not.toHaveBeenCalled();
  });

  it('does not send email when tenant has no loginEmail', async () => {
    prisma.whatsAppSession.findUnique.mockResolvedValue({
      id: 'session-1',
      disconnectNotifiedAt: null,
    });
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      name: 'Test Tenant',
      loginEmail: null,
    });

    const { notifyDisconnectIfNeeded } = require('../../src/services/baileysManager');
    await notifyDisconnectIfNeeded('tenant-1', 'session-1');

    expect(sendDisconnectAlertEmail).not.toHaveBeenCalled();
    expect(prisma.whatsAppSession.updateMany).not.toHaveBeenCalled();
  });

  it('sends email and updates disconnectNotifiedAt when conditions are met', async () => {
    prisma.whatsAppSession.findUnique.mockResolvedValue({
      id: 'session-1',
      disconnectNotifiedAt: null,
    });
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      name: 'Acme Corp',
      loginEmail: 'admin@acme.com',
    });
    prisma.whatsAppSession.updateMany.mockResolvedValue({ count: 1 });

    const { notifyDisconnectIfNeeded } = require('../../src/services/baileysManager');
    await notifyDisconnectIfNeeded('tenant-1', 'session-1');

    expect(sendDisconnectAlertEmail).toHaveBeenCalledWith('admin@acme.com', 'Acme Corp');
    expect(prisma.whatsAppSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { disconnectNotifiedAt: expect.any(Date) },
    });
  });

  it('does nothing when session record is not found', async () => {
    prisma.whatsAppSession.findUnique.mockResolvedValue(null);

    const { notifyDisconnectIfNeeded } = require('../../src/services/baileysManager');
    await notifyDisconnectIfNeeded('tenant-1', 'session-1');

    expect(sendDisconnectAlertEmail).not.toHaveBeenCalled();
    expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
    expect(prisma.whatsAppSession.updateMany).not.toHaveBeenCalled();
  });
});

// Baileys 7 can address a contact by @lid and attach their phone-number JID as
// key.remoteJidAlt (or the reverse). The filters need both, so the socket handler must
// put it on the queue job — the worker cannot recover it from the stored key later.
describe('incoming message capture', () => {
  const { enqueueIncomingMessage } = require('../../src/queues/messageQueue');

  beforeEach(() => {
    jest.clearAllMocks();
    require('../../src/services/baileysManager').activeSockets.clear();
  });

  async function deliver(key) {
    const handlers = {};
    makeWASocket.mockReturnValueOnce({ ev: { on: (e, fn) => (handlers[e] = fn) }, end: jest.fn() });
    prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', name: 'Acme' });
    const { startSession } = require('../../src/services/baileysManager');
    await startSession('tenant-1', 'session-1');
    await handlers['messages.upsert']({ type: 'notify', messages: [{ key, message: { conversation: 'hi' } }] });
  }

  it('carries the contact\'s alternate JID onto the queue job', async () => {
    await deliver({ remoteJid: '187654321098765@lid', remoteJidAlt: '6591234567@s.whatsapp.net', fromMe: false });
    expect(enqueueIncomingMessage).toHaveBeenCalledWith(
      expect.objectContaining({ remoteJid: '187654321098765@lid', remoteJidAlt: '6591234567@s.whatsapp.net' })
    );
  });

  it('sends null when Baileys knows no alternate JID', async () => {
    await deliver({ remoteJid: '6591234567@s.whatsapp.net', fromMe: false });
    expect(enqueueIncomingMessage).toHaveBeenCalledWith(expect.objectContaining({ remoteJidAlt: null }));
  });
});
