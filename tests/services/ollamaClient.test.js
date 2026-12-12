jest.mock('../../src/config/env', () => ({
  ...jest.requireActual('../../src/config/env'),
  ollama: { baseUrl: 'http://ollama.test', model: 'test-model', timeoutMs: 1234 },
}));

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

const CLASSIFICATION = {
  isGreetingOrWish: true,
  isForwardedContent: false,
  confidenceScore: 0.9,
  detectedLanguage: 'ENGLISH',
  suggestedReply: 'Hi!',
};

// Answers /api/show with the given capabilities and /api/generate with a classification.
function fakeOllama(capabilities) {
  fetch.mockImplementation(async (url) =>
    url.endsWith('/api/show')
      ? jsonResponse({ capabilities })
      : jsonResponse({ response: JSON.stringify(CLASSIFICATION) }),
  );
}

function callsTo(path) {
  return fetch.mock.calls.filter(([url]) => url.endsWith(path));
}

function generatePayload() {
  return JSON.parse(callsTo('/api/generate')[0][1].body);
}

describe('ollamaClient', () => {
  let client;

  beforeEach(() => {
    jest.resetModules();
    global.fetch = jest.fn();
    client = require('../../src/services/ollamaClient');
  });

  afterEach(() => {
    delete global.fetch;
    jest.restoreAllMocks();
  });

  describe('modelSupportsImages', () => {
    it('resolves true when /api/show lists "vision"', async () => {
      fakeOllama(['completion', 'vision']);

      await expect(client.modelSupportsImages()).resolves.toBe(true);
      expect(fetch).toHaveBeenCalledWith(
        'http://ollama.test/api/show',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ model: 'test-model' }) }),
      );
    });

    it('resolves false when /api/show does not list "vision"', async () => {
      fakeOllama(['completion']);

      await expect(client.modelSupportsImages()).resolves.toBe(false);
    });

    it('gives the capability check its own short timeout', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      fakeOllama([]);

      await client.modelSupportsImages();

      expect(timeoutSpy).toHaveBeenCalledWith(10000);
      expect(callsTo('/api/show')[0][1].signal).toBeInstanceOf(AbortSignal);
    });

    it('caches the answer for the process', async () => {
      fakeOllama(['completion', 'vision']);

      await client.modelSupportsImages();
      await client.classifyWithOllama({ text: 'Hello' });

      expect(callsTo('/api/show')).toHaveLength(1);
    });

    it('resolves false when /api/show fails, and asks again next call', async () => {
      fetch
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockResolvedValueOnce(jsonResponse({}, false, 500))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['vision'] }));

      await expect(client.modelSupportsImages()).resolves.toBe(false);
      await expect(client.modelSupportsImages()).resolves.toBe(false);
      await expect(client.modelSupportsImages()).resolves.toBe(true);
      expect(fetch).toHaveBeenCalledTimes(3);
    });
  });

  describe('classifyWithOllama', () => {
    it('omits images for a text-only model and classifies the caption', async () => {
      fakeOllama(['completion']);

      const result = await client.classifyWithOllama({ text: 'Happy birthday!', imageBase64: 'aW1n' });

      expect(generatePayload()).not.toHaveProperty('images');
      expect(generatePayload().prompt).toBe('Happy birthday!');
      expect(result).toEqual(CLASSIFICATION);
    });

    it('sends images for a vision model', async () => {
      fakeOllama(['completion', 'vision']);

      await client.classifyWithOllama({ text: 'Look', imageBase64: 'aW1n' });

      expect(generatePayload().images).toEqual(['aW1n']);
    });

    // qwen3.5 thinks before answering unless told not to: 124 s a message instead of
    // 6.6 s in testing. The answer itself is the same either way.
    it('tells a thinking model not to think', async () => {
      fakeOllama(['completion', 'thinking']);

      await client.classifyWithOllama({ text: 'Hello' });

      expect(generatePayload().think).toBe(false);
    });

    it('sends no think flag to a model that cannot think', async () => {
      fakeOllama(['completion']);

      await client.classifyWithOllama({ text: 'Hello' });

      expect(generatePayload()).not.toHaveProperty('think');
    });

    it('gives the AI request a timeout', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      fakeOllama([]);

      await client.classifyWithOllama({ text: 'Hello' });

      expect(timeoutSpy).toHaveBeenCalledWith(1234);
      expect(callsTo('/api/generate')[0][1].signal).toBeInstanceOf(AbortSignal);
    });

    it('lets a timeout fail the call instead of treating it as an unreadable answer', async () => {
      const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      fetch.mockImplementation(async (url) => {
        if (url.endsWith('/api/show')) return jsonResponse({ capabilities: [] });
        throw timeout;
      });

      await expect(client.classifyWithOllama({ text: 'Hello' })).rejects.toBe(timeout);
    });
  });
});
