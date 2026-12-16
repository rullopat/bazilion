import { defineConfig } from 'vitest/config'

// CLI integration tests boot a real daemon and chain several CLI subprocesses, and a process takes
// about twice as long to start on Windows: on GitHub's Windows runners the same test took 14 s on
// one run and 33 s on another.
const limit = process.platform === 'win32' ? 60_000 : 30_000

export default defineConfig({
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Every test file gets a throwaway BAZILION_HOME under one scratch root per run.
    globalSetup: ['./vitest.global-setup.ts'],
    setupFiles: ['./vitest.setup.ts'],
    hookTimeout: limit,
    testTimeout: limit,
  },
})
