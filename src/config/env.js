// quiet: dotenv >= 17 otherwise prints an "injected env" line on every load.
require('dotenv').config({ quiet: true });

const required = ['DATABASE_URL', 'REDIS_URL', 'OLLAMA_BASE_URL', 'SESSION_SECRET', 'APP_BASE_URL'];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

/**
 * Reads a whole-number setting. Unset or empty gives the default; anything else must
 * be a whole number within [min, max], or startup fails loudly rather than running
 * with a silently mangled value (parseInt('2.5') would quietly become 2).
 */
function readIntEnv(name, defaultValue, { min, max }) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const value = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}

module.exports = {
  readIntEnv,
  // How many inbound messages are classified at once. 1 on a small machine (a
  // Raspberry Pi runs one AI request at a time anyway).
  messageWorkerConcurrency: readIntEnv('MESSAGE_WORKER_CONCURRENCY', 5, { min: 1, max: 20 }),
  port: parseInt(process.env.PORT || '3000', 10),
  logLevel: process.env.LOG_LEVEL || 'info',
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL,
  sessionSecret: process.env.SESSION_SECRET,
  // Whether the session cookie carries the Secure flag. Explicit, NOT derived from
  // NODE_ENV: the Docker image sets NODE_ENV=production even for local runs, and a
  // Secure cookie is silently dropped by express-session over plain HTTP, which
  // makes login return 200 while never establishing a session. Set to true only
  // when the portal is actually served over HTTPS.
  sessionCookieSecure: process.env.SESSION_COOKIE_SECURE === 'true',
  // Public origin of the web portal. Used to build password-reset links; never
  // derive these from the request's Origin header, which the caller controls.
  appBaseUrl: process.env.APP_BASE_URL.replace(/\/+$/, ''),
  ollama: {
    baseUrl: process.env.OLLAMA_BASE_URL,
    model: process.env.OLLAMA_MODEL || 'qwen3.5:4b',
    // Capped at 300 s: Node's fetch gives up waiting for response headers then,
    // so a larger value would silently not apply.
    timeoutMs: readIntEnv('OLLAMA_TIMEOUT_MS', 300000, { min: 1000, max: 300000 }),
  },
  smtp: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.EMAIL_FROM || 'no-reply@localhost',
  },
};
