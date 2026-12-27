// What a store itself says stands in the way of another purchase there. Asked right before a checkout opens, whatever the
// screen and the API thought: each store is the last one who knows, and a second subscription beside a live one is charged
// too. Both SDKs' subscriptions fit (dates as dates or as text), so this needs neither of them and can be tested.

import { STORE_RETRY_MS } from '@sepia/contracts'

type When = Date | string | null | undefined

export interface HeldSubscription {
  isActive: boolean
  purchaseDate?: When
  expiresDate?: When
  unsubscribeDetectedAt?: When
  refundedAt?: When
}

const ms = (t: When): number | null => (t ? new Date(t).getTime() : null)

/**
 * running: it is on. unpaid: its time is up, nobody canceled it, and the store may still be trying to charge the renewal.
 * refunded: the money went back, and it was never canceled. null: nothing here can be charged again.
 * A subscription is over only when it was canceled, or when the longest time a store tries for has passed.
 */
export function inTheWay(subs: readonly HeldSubscription[], now = Date.now()): 'running' | 'unpaid' | 'refunded' | null {
  const bought = (s: HeldSubscription) => ms(s.purchaseDate) ?? 0
  const states = subs.map((s) => {
    const [end, back] = [ms(s.expiresDate), ms(s.refundedAt)]
    const others = subs.filter((o) => o !== s)
    // A refund of an earlier period does not concern the one paid for since.
    if (back !== null && back >= bought(s)) {
      // Changed into another one in the middle of its year: it ended by that.
      const changed = end !== null && others.some((o) => Math.abs(bought(o) - end) < 10 * 60_000)
      return s.unsubscribeDetectedAt || changed ? null : 'refunded'
    }
    if (s.isActive) return 'running'
    if (s.unsubscribeDetectedAt || others.some((o) => bought(o) > bought(s))) return null
    return end === null || now < end + STORE_RETRY_MS ? 'unpaid' : null
  })
  return (['running', 'unpaid', 'refunded'] as const).find((x) => states.includes(x)) ?? null
}
