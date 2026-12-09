import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['apps/*/tests/**/*.test.ts', 'tests/**/*.test.ts'],
    passWithNoTests: false,
    testTimeout: 15_000,
  },
});
