const { buildSystemPrompt } = require('../../src/services/ollamaClient');

// Regression: the original prompt described only the classification task and gave the
// model no identity, so "what is your name" was answered with the model's own name
// ("Hi there! I'm Gemma, a large language model...") and sent to a real contact.
describe('buildSystemPrompt', () => {
  const TENANT = {
    assistantName: 'Aria',
    ownerName: 'Alex',
    businessInfo: 'Runs a BBQ catering business in Singapore.',
    personaInstructions: 'Always confirm the event date before quoting.',
  };

  it('states the assistant identity and who it represents', () => {
    const prompt = buildSystemPrompt(TENANT, 'Sarah');
    expect(prompt).toContain('You are Aria');
    expect(prompt).toContain('on behalf of Alex');
    expect(prompt).toContain('Runs a BBQ catering business in Singapore.');
    expect(prompt).toContain('Always confirm the event date before quoting.');
  });

  it('forbids disclosing the underlying model', () => {
    const prompt = buildSystemPrompt(TENANT, 'Sarah');
    expect(prompt).toMatch(/Never reveal that you are an AI/i);
    expect(prompt).toMatch(/If asked your name, answer "Aria"/);
  });

  it('passes the sender name through for personalization', () => {
    expect(buildSystemPrompt(TENANT, 'Sarah')).toContain('replying to Sarah');
  });

  it('tells the model not to invent a name when the sender is unknown', () => {
    const prompt = buildSystemPrompt(TENANT, null);
    expect(prompt).not.toContain('replying to');
    expect(prompt).toMatch(/do not guess or invent one/i);
  });

  it('degrades to a generic voice for an unconfigured tenant', () => {
    const prompt = buildSystemPrompt({}, null);
    expect(prompt).toContain('You are a WhatsApp assistant');
    expect(prompt).toMatch(/Never reveal that you are an AI/i);
    expect(prompt).not.toContain('undefined');
    expect(prompt).not.toContain('null');
  });

  it('falls back to the owner name when no assistant name is set', () => {
    const prompt = buildSystemPrompt({ ownerName: 'Alex' }, null);
    expect(prompt).toContain('on behalf of Alex');
    expect(prompt).toMatch(/If asked your name, answer "Alex"/);
  });

  it('always includes the JSON schema the parser depends on', () => {
    expect(buildSystemPrompt({}, null)).toContain('"suggestedReply"');
  });

  // Regression: a persona written for sales ("confirm a date and location of the expected
  // demo") was applied to every reply, so "assalamu alaikum" got a demo proposal back, and
  // "Hi, can we do the demo next week?" was answered with a yes. With "greetings only" on,
  // only greetings are sent, so the reply must be a greeting and nothing more.
  describe('with greetings only on', () => {
    const SALES_TENANT = { ...TENANT, greetingsOnly: true, personaInstructions: 'Confirm a date for the demo.' };

    // Even a friendly extra ("Hope you're having a wonderful day.") is more than the
    // owner wants sent on their behalf: the reply is the matching greeting alone.
    it('limits the reply to the matching greeting alone, overriding the persona', () => {
      const prompt = buildSystemPrompt(SALES_TENANT, 'Sarah');
      expect(prompt).toMatch(/only the matching greeting/);
      expect(prompt).toMatch(/Add nothing after it/);
      expect(prompt).toMatch(/even if the instructions above ask for them/);
      expect(prompt.indexOf('only the matching greeting')).toBeGreaterThan(
        prompt.indexOf('Confirm a date for the demo.'),
      );
    });

    it('thanks people who wish the owner well instead of wishing them back', () => {
      expect(buildSystemPrompt(SALES_TENANT, 'Sarah')).toMatch(/"Thank you!" when they wish the owner well/);
    });
  });

  it('adds no greeting-only limit when greetings only is off', () => {
    const prompt = buildSystemPrompt({ ...TENANT, greetingsOnly: false }, 'Sarah');
    expect(prompt).not.toMatch(/only the matching greeting/);
  });
});
