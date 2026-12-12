// Real-Redis smoke test: BullMQ round trip, connect-redis v6 session store, and the
// Baileys auth state, against a throwaway redis:7. The Jest suite mocks Redis, so run
// this after any bullmq / ioredis / connect-redis / Baileys upgrade. Usage (repo root):
//   docker run --rm -d --name pa-smoke-redis -p 127.0.0.1:6391:6379 redis:7 --requirepass smokepass
//   node scripts/smoke/redis-smoke.js && docker stop pa-smoke-redis
const { createRequire } = require('module');
const root = process.cwd();
const r = createRequire(root + '/package.json');
process.env.REDIS_URL ||= 'redis://:smokepass@127.0.0.1:6391';
Object.assign(process.env, { DATABASE_URL: 'postgresql://x', OLLAMA_BASE_URL: 'http://x', SESSION_SECRET: 's', APP_BASE_URL: 'http://x', LOG_LEVEL: 'silent' });
const { Queue, Worker, QueueEvents } = r('bullmq');
const session = r('express-session');
const { createRedisConnection } = r('./src/config/redis');
const { useRedisAuthState, clearAuthState } = r('./src/services/redisAuthState');
const out = (k, v) => console.log(k.padEnd(34), v);

(async () => {
  out('versions', `bullmq ${r('bullmq/package.json').version}, ioredis ${r('ioredis/package.json').version}`);
  const conn = createRedisConnection();
  out('protocol (HELLO)', (await conn.call('HELLO')).toString().includes('proto,3') ? 'RESP3' : 'RESP2');

  // 1. BullMQ round trip
  const name = 'smoke-' + Date.now();
  const q = new Queue(name, { connection: createRedisConnection() });
  const done = new Promise((res, rej) => {
    const w = new Worker(name, async (job) => ({ echoed: job.data.n * 2 }), { connection: createRedisConnection() });
    w.on('completed', (job, rv) => res({ w, rv }));
    w.on('failed', (job, e) => rej(e));
  });
  await q.add('t', { n: 21 }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 1000, removeOnFail: 5000 });
  const { w, rv } = await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]);
  out('bullmq job result', JSON.stringify(rv));
  out('bullmq getJobCounts', JSON.stringify(await q.getJobCounts('waiting', 'active', 'failed')));
  await w.close(); await q.obliterate({ force: true }); await q.close();

  // 2. connect-redis v6 session store with an ioredis client
  const RedisStore = r('connect-redis')(session);
  const store = new RedisStore({ client: createRedisConnection(), prefix: 'smoke-sess:' });
  const p = (fn) => new Promise((res, rej) => fn((e, v) => (e ? rej(e) : res(v))));
  const sess = { cookie: { maxAge: 60000, originalMaxAge: 60000 }, tenantId: 'tenant-smoke' };
  await p((cb) => store.set('sid1', sess, cb));
  const got = await p((cb) => store.get('sid1', cb));
  await p((cb) => store.touch('sid1', sess, cb));
  const ids = await p((cb) => store.ids(cb));
  await p((cb) => store.destroy('sid1', cb));
  const gone = await p((cb) => store.get('sid1', cb));
  out('session set/get/touch/ids/destroy', `${got?.tenantId} / ids=${JSON.stringify(ids)} / after destroy=${gone}`);

  // 3. Baileys auth state round trip (creds + signal keys, incl. a delete)
  const redis = createRedisConnection();
  const { state, saveCreds } = await useRedisAuthState(redis, 'smoke-tenant');
  await saveCreds();
  await state.keys.set({ 'pre-key': { 1: { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5]) }, 2: null }, 'lid-mapping': { abc: 'x@lid' } });
  const back = await state.keys.get('pre-key', ['1', '2']);
  const lid = await state.keys.get('lid-mapping', ['abc']);
  const again = await useRedisAuthState(redis, 'smoke-tenant');
  out('auth creds persisted', again.state.creds.registrationId === state.creds.registrationId);
  out('auth keys round trip', `${Buffer.from(back['1'].public).toString('hex')} / missing=${back['2'] ?? 'null'} / lid=${lid.abc}`);
  await clearAuthState(redis, 'smoke-tenant');
  out('auth state cleared', (await redis.keys('tenant:smoke-tenant:*')).length === 0);

  console.log('SMOKE OK');
  process.exit(0);
})().catch((e) => { console.error('SMOKE FAILED:', e); process.exit(1); });
