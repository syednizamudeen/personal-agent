// dotenv >= 17 prints an "injected env" line on every config() call (to stderr since
// 18) unless told to be quiet. env.js is required by every process and many test files,
// so that line would land in every boot log and every Jest worker.
describe('env config', () => {
  it('loads without printing anything', () => {
    const spies = [
      jest.spyOn(process.stdout, 'write').mockImplementation(() => true),
      jest.spyOn(process.stderr, 'write').mockImplementation(() => true),
      ...['log', 'info', 'warn', 'error', 'debug'].map((m) => jest.spyOn(console, m).mockImplementation(() => {})),
    ];

    try {
      jest.isolateModules(() => require('../../src/config/env'));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

// Loads a fresh copy of env.js with the given variables. A key set to '' counts as
// unset by env.js, and it stops dotenv filling the key from a developer's real .env.
function loadEnv(vars) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    process.env[key] = vars[key];
  }
  try {
    let env;
    jest.isolateModules(() => {
      env = require('../../src/config/env');
    });
    return env;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('OLLAMA_MODEL', () => {
  // Chosen from a 13-message comparison of six small models (2026-12-12): right on every
  // reply/skip decision, and the only one to answer Tamil in Tamil.
  it('defaults to qwen3.5:4b', () => {
    expect(loadEnv({ OLLAMA_MODEL: '' }).ollama.model).toBe('qwen3.5:4b');
  });

  it('uses the configured model when set', () => {
    expect(loadEnv({ OLLAMA_MODEL: 'llama3.2:3b' }).ollama.model).toBe('llama3.2:3b');
  });
});

describe('MESSAGE_WORKER_CONCURRENCY', () => {
  it('defaults to 5 when unset or empty', () => {
    expect(loadEnv({ MESSAGE_WORKER_CONCURRENCY: '' }).messageWorkerConcurrency).toBe(5);
  });

  it('accepts a whole number in range', () => {
    expect(loadEnv({ MESSAGE_WORKER_CONCURRENCY: '1' }).messageWorkerConcurrency).toBe(1);
  });

  it.each(['0', '21', 'abc', '2.5', '-1'])('refuses %p', (raw) => {
    expect(() => loadEnv({ MESSAGE_WORKER_CONCURRENCY: raw })).toThrow(
      `Invalid MESSAGE_WORKER_CONCURRENCY: expected a whole number from 1 to 20, got "${raw}"`,
    );
  });
});

describe('OLLAMA_TIMEOUT_MS', () => {
  it('defaults to 300000 (Node fetch stops waiting for headers at 300 s anyway)', () => {
    expect(loadEnv({ OLLAMA_TIMEOUT_MS: '' }).ollama.timeoutMs).toBe(300000);
  });

  it.each(['999', '300001', 'soon'])('refuses %p', (raw) => {
    expect(() => loadEnv({ OLLAMA_TIMEOUT_MS: raw })).toThrow(/Invalid OLLAMA_TIMEOUT_MS/);
  });
});
