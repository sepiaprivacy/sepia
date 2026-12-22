// Fallback for platforms with neither provider.native.ts nor provider.web.ts (and what TypeScript resolves
// `./provider` to). Metro picks provider.native.ts on iOS/Android and provider.web.ts on the web.

import type { BillingProvider } from './types'

export function createStoreProvider(): BillingProvider | null {
  return null
}
