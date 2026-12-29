import { defineConfig } from 'vitest/config'

// A whole round over the real catalog, on invented answers. Never part of `pnpm test` (docs/investigator.md, "A whole round").
export default defineConfig({ test: { root: import.meta.dirname, include: ['*.trial.ts'], hookTimeout: 60_000, reporters: ['default'] } })
