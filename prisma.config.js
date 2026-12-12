// Prisma 7 moved the datasource URL out of schema.prisma, and its CLI no longer loads
// .env by itself. CommonJS like the rest of the app. process.env rather than the
// `env()` helper on purpose: env() throws when DATABASE_URL is unset, and the Docker
// builder stage runs `prisma generate` without one (generate never connects).
require('dotenv').config({ quiet: true });
const { defineConfig } = require('prisma/config');

module.exports = defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
});
