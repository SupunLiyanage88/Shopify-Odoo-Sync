import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({ test: {
  css: { include: /\.css(?:\?|$)/, modules: { classNameStrategy: 'scoped' } },
  fileParallelism: false,
  env: { DATABASE_URL: `file:${resolve('.tmp/test.sqlite').replaceAll('\\', '/')}`, ALLOWED_SHOP:'test.myshopify.com', LIVE_TEST_CONFIRMED:'true' },
  setupFiles: ['tests/setup.ts'],
  include: ['tests/**/*.test.ts'],
}});
