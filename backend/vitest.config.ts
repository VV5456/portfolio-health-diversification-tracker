import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Download the in-memory MongoDB binary once, before parallel test files start.
    globalSetup: ['tests/setup/globalSetup.ts'],
    // First run on a fresh machine may still be waiting on that download.
    hookTimeout: 120_000
  }
});
