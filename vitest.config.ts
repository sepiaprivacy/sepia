import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
    // API test files close their harness in afterAll, which stops pg-boss gracefully (up to 20 s while a job finishes).
    // With every file running in parallel against one Postgres that can pass the default 10 s hook budget.
    hookTimeout: 40_000,
    // Each API test file holds its own connections to the one Postgres (the app's pool and pg-boss), and a stock
    // Postgres allows 100. A worker per core on a large machine ran past that ("too many clients") now and then.
    // Pass --maxWorkers to change it, and lower it further when several runs share one database.
    maxWorkers: 6,
  },
})
