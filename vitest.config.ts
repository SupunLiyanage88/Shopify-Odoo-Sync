import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './scripts/test-database.mjs';

process.env.DATABASE_URL = testDatabaseUrl();
process.env.DIRECT_URL = process.env.DATABASE_URL;

export default defineConfig({ test: {
  css: { include: /\.css(?:\?|$)/, modules: { classNameStrategy: 'scoped' } },
  fileParallelism: false,
  env: { ALLOWED_SHOP:'test.myshopify.com', LIVE_TEST_CONFIRMED:'true' },
  setupFiles: ['tests/setup.ts'],
  include: ['tests/**/*.test.ts'],
}});
