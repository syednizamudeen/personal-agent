// Boots the REAL composed app (src/app.js — the same factory server.js uses), so
// route mount order is exercised for real. Router-only test apps cannot catch the
// class of bug this file guards: '/api/v1' is a prefix of '/api/v1/portal' and
// '/api/v1/admin', and routes/api.js has a path-less requireTenant gate that 401s
// every request reaching it. If apiRoutes is mounted first, portal/admin requests
// die on the x-api-key gate before their own routers ever run.
jest.mock('../src/db/prisma', () => ({
  tenant: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  superAdmin: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn() },
  whatsAppSession: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  messageLog: { findMany: jest.fn() },
  correctionRule: { findMany: jest.fn(), create: jest.fn(), update: jest.fn(), findFirst: jest.fn() },
  auditLog: { create: jest.fn(), findMany: jest.fn() },
  passwordResetToken: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
}));
jest.mock('../src/services/baileysManager', () => ({
  startSession: jest.fn(),
  reconnectSession: jest.fn(),
  resumeActiveSessions: jest.fn(),
}));
// These open real Redis connections at module load, which the route modules pull in.
jest.mock('../src/queues/messageQueue', () => ({
  messageQueue: { getJobCounts: jest.fn() },
  enqueueIncomingMessage: jest.fn(),
  startMessageWorker: jest.fn(),
}));
jest.mock('../src/queues/replyQueue', () => ({
  replyQueue: { getJobCounts: jest.fn() },
  enqueueOutgoingReply: jest.fn(),
  startReplyWorker: jest.fn(),
}));
jest.mock('../src/config/redis', () => ({ createRedisConnection: jest.fn(() => ({})) }));
jest.mock('../src/services/authService', () => ({
  verifyPassword: jest.fn(),
  hashPassword: jest.fn(async () => 'hashed'),
}));

const session = require('express-session');
const request = require('supertest');
const prisma = require('../src/db/prisma');
const { verifyPassword } = require('../src/services/authService');
const { createApp } = require('../src/app');

const API_KEY_ERROR = 'x-api-key header is required';

function buildApp(opts = {}) {
  return createApp({ sessionStore: new session.MemoryStore(), ...opts });
}

function setCookieHeader(res) {
  return res.headers['set-cookie'] || [];
}

describe('composed app route mount order', () => {
  beforeEach(() => jest.clearAllMocks());

  it('routes POST /api/v1/portal/login to the portal router, not the x-api-key gate', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null); // no such tenant -> bad credentials

    const res = await request(buildApp())
      .post('/api/v1/portal/login')
      .send({ email: 'nobody@example.com', password: 'wrong-password' });

    expect(res.body.error).not.toBe(API_KEY_ERROR);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid email or password' });
  });

  it('routes POST /api/v1/admin/login to the admin router, not the x-api-key gate', async () => {
    prisma.superAdmin.findUnique.mockResolvedValue(null);

    const res = await request(buildApp())
      .post('/api/v1/admin/login')
      .send({ email: 'nobody@example.com', password: 'wrong-password' });

    expect(res.body.error).not.toBe(API_KEY_ERROR);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid email or password' });
  });

  it('routes POST /api/v1/portal/forgot-password to the portal router', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null);

    const res = await request(buildApp())
      .post('/api/v1/portal/forgot-password')
      .send({ email: 'nobody@example.com' });

    expect(res.body.error).not.toBe(API_KEY_ERROR);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('reaches the session-auth gate (not the api-key gate) for guarded portal routes', async () => {
    const res = await request(buildApp()).get('/api/v1/portal/messages');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Not logged in' });
  });

  it('reaches the session-auth gate (not the api-key gate) for guarded admin routes', async () => {
    const res = await request(buildApp()).get('/api/v1/admin/tenants');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Not logged in' });
  });

  it('still requires x-api-key on the pre-existing /api/v1 routes', async () => {
    const res = await request(buildApp()).post('/api/v1/sessions').send({});

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: API_KEY_ERROR });
  });

  it('still rejects an unknown x-api-key on the pre-existing /api/v1 routes', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null);

    const res = await request(buildApp()).get('/api/v1/messages').set('x-api-key', 'bogus');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid API key' });
  });

  it('turns a Prisma failure inside an async route into a 500, not an unhandled rejection', async () => {
    // requireSuperAdmin resolves, then the tenant list query blows up.
    prisma.superAdmin.findUnique.mockResolvedValue({ id: 'admin-1', email: 'a@b.com' });
    prisma.tenant.findMany.mockRejectedValue(new Error('connection lost'));

    const rejections = [];
    const onRejection = (err) => rejections.push(err);
    process.on('unhandledRejection', onRejection);
    try {
      // Log in so requireSuperAdmin passes.
      verifyPassword.mockResolvedValue(true);
      const agent = request.agent(buildApp());
      await agent.post('/api/v1/admin/login').send({ email: 'a@b.com', password: 'pw-long-enough' });

      const res = await agent.get('/api/v1/admin/tenants');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Internal server error' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('returns 409 rather than crashing when a super-admin email is already taken', async () => {
    prisma.superAdmin.findUnique.mockResolvedValue({ id: 'admin-1', email: 'a@b.com' });
    prisma.superAdmin.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
    );

    verifyPassword.mockResolvedValue(true);
    const agent = request.agent(buildApp());
    await agent.post('/api/v1/admin/login').send({ email: 'a@b.com', password: 'pw-long-enough' });

    const res = await agent
      .post('/api/v1/admin/super-admins')
      .send({ email: 'taken@b.com', password: 'pw-long-enough' });
    expect(res.status).toBe(409);
  });

  // A successful login used to return 200 with NO Set-Cookie at all: cookie.secure was
  // derived from NODE_ENV, the Docker image pins NODE_ENV=production, and express-session
  // silently declines to emit a Secure cookie over plain HTTP. The API looked healthy while
  // no session was ever established, so the SPA bounced straight back to the login screen.
  describe('session cookie emission', () => {
    beforeEach(() => {
      prisma.superAdmin.findUnique.mockResolvedValue({ id: 'admin-1', email: 'a@b.com' });
      verifyPassword.mockResolvedValue(true);
    });

    it('sets a session cookie on successful login over plain HTTP', async () => {
      const res = await request(buildApp({ cookieSecure: false }))
        .post('/api/v1/admin/login')
        .send({ email: 'a@b.com', password: 'pw-long-enough' });

      expect(res.status).toBe(200);
      expect(setCookieHeader(res)).toHaveLength(1);
      expect(setCookieHeader(res)[0]).not.toMatch(/Secure/i);
    });

    it('withholds the cookie over plain HTTP when secure cookies are required', async () => {
      const res = await request(buildApp({ cookieSecure: true }))
        .post('/api/v1/admin/login')
        .send({ email: 'a@b.com', password: 'pw-long-enough' });

      expect(res.status).toBe(200);
      expect(setCookieHeader(res)).toHaveLength(0);
    });

    it('sets a Secure cookie when a trusted proxy reports an HTTPS hop', async () => {
      const res = await request(buildApp({ cookieSecure: true }))
        .post('/api/v1/admin/login')
        .set('X-Forwarded-Proto', 'https')
        .send({ email: 'a@b.com', password: 'pw-long-enough' });

      expect(res.status).toBe(200);
      expect(setCookieHeader(res)).toHaveLength(1);
      expect(setCookieHeader(res)[0]).toMatch(/Secure/i);
    });

    it('keeps an authenticated session across requests', async () => {
      prisma.tenant.findMany.mockResolvedValue([]);
      const agent = request.agent(buildApp({ cookieSecure: false }));

      await agent.post('/api/v1/admin/login').send({ email: 'a@b.com', password: 'pw-long-enough' });
      const res = await agent.get('/api/v1/admin/tenants');

      expect(res.status).toBe(200);
    });
  });

  // Express 5 leaves req.body undefined when no parser ran (Express 4 always set {}), and
  // 19 handlers destructure req.body directly — a body-less or non-JSON POST would throw
  // and surface as a 500 instead of the handler's own 4xx.
  describe('requests without a JSON body', () => {
    it('answers a body-less login with 401, not a 500', async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);
      const res = await request(buildApp()).post('/api/v1/portal/login');
      expect(res.status).toBe(401);
    });

    it('answers a non-JSON login with 401, not a 500', async () => {
      prisma.superAdmin.findUnique.mockResolvedValue(null);
      const res = await request(buildApp())
        .post('/api/v1/admin/login')
        .set('Content-Type', 'text/plain')
        .send('email=x&password=y');
      expect(res.status).toBe(401);
    });
  });

  it('serves /health', async () => {
    const res = await request(buildApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});
