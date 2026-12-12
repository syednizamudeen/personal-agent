const { resolveOutcome } = require('../../src/services/replyGenerator');

describe('resolveOutcome', () => {
  it('flags an unreadable image for review even when greetingsOnly is on', () => {
    expect(resolveOutcome({ source: 'IMAGE_UNREADABLE' }, { greetingsOnly: true })).toEqual({
      status: 'FLAGGED_FOR_REVIEW',
      reply: null,
    });
  });
});
