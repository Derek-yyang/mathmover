import path from 'node:path';
import { defineConfig } from 'vitest/config';

const frontend = path.resolve(__dirname, '..');
export default defineConfig({
  root: frontend,
  resolve: { alias: { '@': frontend } },
  test: { include: ['online/server/*.test.ts'], testTimeout: 60000 },
});
