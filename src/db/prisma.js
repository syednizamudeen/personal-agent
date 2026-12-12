const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { databaseUrl } = require('../config/env');

// Prisma 7 has no built-in query engine: the client connects through a driver
// adapter, here node-postgres (pg), which also owns connection pooling now.
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

module.exports = prisma;
