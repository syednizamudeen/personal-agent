const IORedis = require('ioredis');
const { redisUrl } = require('./env');

// BullMQ requires maxRetriesPerRequest: null on connections it owns.
// protocol: 2 — ioredis 6 defaults to RESP3, which BullMQ had not certified as of
// December 2026. RESP2 is exactly what ioredis 5 spoke; drop this once BullMQ
// supports RESP3 officially.
function createRedisConnection() {
  return new IORedis(redisUrl, { maxRetriesPerRequest: null, protocol: 2 });
}

module.exports = { createRedisConnection };
