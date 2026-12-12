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
