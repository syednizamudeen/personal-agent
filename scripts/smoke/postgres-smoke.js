// Real-Postgres smoke test: Prisma client via the pg adapter, either-JID filter queries,
// audit-log JSON nulls, and the P2002/P2025 codes the code branches on. The Jest suite
// mocks Prisma, so run this after any Prisma / pg upgrade or schema change. Usage (repo root):
//   docker run --rm -d --name pa-smoke-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=smokepg \
//     -e POSTGRES_DB=personal_agent -p 127.0.0.1:5439:5432 postgres:16
//   export DATABASE_URL='postgresql://postgres:smokepg@127.0.0.1:5439/personal_agent?schema=public'
//   npx prisma migrate deploy && node scripts/smoke/postgres-smoke.js && docker stop pa-smoke-pg
// Never point DATABASE_URL at a real database: this creates and leaves test rows.
const { createRequire } = require('module');
const r = createRequire(process.cwd() + '/package.json');
Object.assign(process.env, { REDIS_URL: 'redis://x', OLLAMA_BASE_URL: 'http://x', SESSION_SECRET: 's', APP_BASE_URL: 'http://x', LOG_LEVEL: 'silent' });
const prisma = r('./src/db/prisma');
const { shouldSkip, SkipReason } = r('./src/services/messageFilter');
const { writeAuditLog } = r('./src/services/auditService');
const out = (k, v) => console.log(k.padEnd(44), v);
const LID = '187654321098765@lid', PN = '6591234567@s.whatsapp.net';

(async () => {
  out('client version', r('@prisma/client/package.json').version);
  const tenant = await prisma.tenant.create({ data: { name: 'Smoke Tenant', apiKey: 'smoke-' + Date.now() } }).catch(async (e) => {
    if (String(e.message).includes('apiKey')) throw e; return prisma.tenant.create({ data: { name: 'Smoke Tenant' } });
  });
  out('tenant created (defaults applied)', `greetingsOnly=${tenant.greetingsOnly} rateLimitMinutes=${tenant.rateLimitMinutes} policy=${tenant.contactPolicy}`);
  const session = await prisma.whatsAppSession.create({ data: { tenantId: tenant.id } });

  // Either-JID matching against real SQL: a reply logged under the phone-number JID
  // must rate-limit the same contact arriving as @lid.
  await prisma.messageLog.create({ data: { tenantId: tenant.id, sessionId: session.id, remoteJid: PN, messageType: 'text', status: 'AUTO_REPLIED' } });
  const t = { ...tenant, autoReplyBurstLimit: 5 };
  out('@lid sender w/ alt=PN, PN history -> ', await shouldSkip(t, LID, { remoteJidAlt: PN }));
  out('@lid sender w/o alt (no link known) -> ', await shouldSkip(t, LID));
  const logged = await prisma.messageLog.create({ data: { tenantId: tenant.id, sessionId: session.id, remoteJid: LID, remoteJidAlt: PN, messageType: 'text', status: 'AUTO_REPLIED' } });
  out('remoteJidAlt persisted', logged.remoteJidAlt === PN);
  await prisma.messageLog.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.contactFilter.create({ data: { tenantId: tenant.id, jid: PN, type: 'BLOCK' } });
  out('BLOCK saved by PN vs @lid sender -> ', await shouldSkip(t, LID, { remoteJidAlt: PN }));

  // Audit log: plain null into Json? columns (flagged as unverified by research).
  await writeAuditLog({ actorType: 'SUPER_ADMIN', actorId: 'sa-1', action: 'SMOKE', targetType: 'TENANT', targetId: tenant.id, tenantId: tenant.id, beforeData: null, afterData: { status: 'ACTIVE' } });
  const audit = await prisma.auditLog.findFirst({ where: { action: 'SMOKE' } });
  out('audit null/Json write+read', `before=${JSON.stringify(audit.beforeData)} after=${JSON.stringify(audit.afterData)}`);

  // Error codes the code branches on.
  out('updateMany on missing row -> count', (await prisma.whatsAppSession.updateMany({ where: { id: 'nope' }, data: { status: 'DISCONNECTED' } })).count);
  await prisma.superAdmin.create({ data: { email: 'dup@smoke.test', passwordHash: 'x' } });
  const dup = await prisma.superAdmin.create({ data: { email: 'dup@smoke.test', passwordHash: 'x' } }).catch((e) => e.code);
  out('duplicate unique -> error code', dup);
  const miss = await prisma.tenant.update({ where: { id: 'nope' }, data: { name: 'x' } }).catch((e) => e.code);
  out('update missing row -> error code', miss);
  out('transaction', JSON.stringify(await prisma.$transaction([prisma.tenant.count(), prisma.messageLog.count()])));

  await prisma.$disconnect();
  console.log('SMOKE OK');
})().catch((e) => { console.error('SMOKE FAILED:', e); process.exit(1); });
