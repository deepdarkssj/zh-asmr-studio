import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: process.platform === 'win32' ? 20_000 : 5_000,
    include: ['scripts/__tests__/**/*.test.{js,mjs}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['scripts/**/*.mjs'],
      exclude: ['**/__tests__/**'],
      reportOnFailure: true,
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
    globals: true,
    clearMocks: true,
  },
});
