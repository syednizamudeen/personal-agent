jest.mock('ioredis', () => jest.fn());

const IORedis = require('ioredis');
const { createRedisConnection } = require('../../src/config/redis');

describe('createRedisConnection', () => {
  it('keeps the options BullMQ and connect-redis depend on', () => {
    createRedisConnection();
    const [url, options] = IORedis.mock.calls[0];

    expect(url).toBe(process.env.REDIS_URL);
    // BullMQ refuses Worker connections without this.
    expect(options.maxRetriesPerRequest).toBeNull();
    // ioredis 6 defaults to RESP3, which BullMQ had not certified as of Dec 2026.
    // Pin RESP2 — the exact wire protocol ioredis 5 spoke — until it is.
    expect(options.protocol).toBe(2);
  });
});
