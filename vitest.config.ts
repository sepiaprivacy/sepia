import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
    // API test files close their harness in afterAll, which stops pg-boss gracefully (up to 20 s while a job finishes).
    // With every file running in parallel against one Postgres that can pass the default 10 s hook budget.
    hookTimeout: 40_000,
  },
})
