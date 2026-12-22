import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api, queryKeys } from '../api'
import { memory } from './memory'
import { useSession } from './session'

/**
 * Sends the /register "product updates" box once the account exists (after the magic link or Google). The box is
 * kept on the device across the round trip; the API records it only as an account's first choice, so it never
 * overrides one made later in Settings. Renders nothing.
 */
export function SignupConsentSync() {
  const session = useSession()
  const qc = useQueryClient()
  useEffect(() => {
    if (session.status !== 'signedIn') return
    let cancelled = false
    void (async () => {
      const pending = await memory.takeSignupConsent()
      if (!pending || cancelled) return
      try {
        const next = await api.setMarketingConsent({ optedIn: pending.optedIn, source: 'signup', wordingVersion: pending.wordingVersion })
        qc.setQueryData(queryKeys.marketing, next)
      } catch {
        // Try again on the next start rather than lose what they ticked.
        await memory.setSignupConsent(pending.optedIn, pending.wordingVersion)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [session.status, qc])
  return null
}
