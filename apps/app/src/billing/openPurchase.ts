import { kv } from '../lib/storage'

const KEY = 'sepia.openPurchase'
/** Longer than a store waits for an approval or a slow card. After that there is nothing left to look for. */
const KEPT_MS = 14 * 86_400_000

/**
 * A purchase that was started on this phone and has not ended yet, as the account it is for. While there is one, the
 * next start asks the store about it (BillingSync), even if the plan page is never opened again.
 */
export const openPurchase = {
  async set(userId: string | null): Promise<void> {
    if (userId) await kv.set(KEY, { userId, at: Date.now() })
    else await kv.remove(KEY)
  },
  /** Is one open for this account? Another person on the same phone must not pick it up under their own name. */
  async for(userId: string): Promise<boolean> {
    const v = await kv.get<{ userId?: unknown; at?: unknown }>(KEY)
    if (!v) return false
    if (typeof v.at !== 'number' || Date.now() - v.at > KEPT_MS) {
      await kv.remove(KEY)
      return false
    }
    return v.userId === userId
  },
}
