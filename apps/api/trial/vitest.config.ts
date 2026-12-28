import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// The trial's own run: never part of `pnpm test`. The catalog of people-search sites and the list of companies are replaced by
// invented ones here, for this run only: no code of the product knows of them.
const invented = ['people-search.json', 'brokers.json']

export default defineConfig({
  plugins: [
    {
      name: 'invented-catalog',
      enforce: 'pre',
      resolveId(id: string) {
        const file = id.startsWith('../data/') ? invented.find((f) => id === `../data/${f}`) : undefined
        return file ? join(import.meta.dirname, 'catalog', file) : null
      },
    },
  ],
  test: { root: import.meta.dirname, include: ['*.trial.ts'], fileParallelism: false, hookTimeout: 60_000, reporters: ['default'] },
})
