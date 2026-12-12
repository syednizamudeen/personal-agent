jest.unmock('../../src/db/prisma');
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn() }));
jest.mock('@prisma/adapter-pg', () => ({ PrismaPg: jest.fn() }));

const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

// Prisma 7 removed the built-in query engine: `new PrismaClient()` with no driver
// adapter no longer connects. The client must be given a pg adapter for DATABASE_URL.
describe('prisma client', () => {
  it('connects through the pg driver adapter using DATABASE_URL', () => {
    jest.isolateModules(() => require('../../src/db/prisma'));

    expect(PrismaPg).toHaveBeenCalledWith({ connectionString: process.env.DATABASE_URL });
    expect(PrismaClient).toHaveBeenCalledWith({ adapter: PrismaPg.mock.instances[0] });
  });
});
