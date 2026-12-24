import { useEffect } from 'react'
import { router } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys } from '../api'
import { useRedeemCode } from '../billing/useRedeemCode'
import { memory } from './memory'
import { useSession } from './session'

/**
 * Uses the access code typed on /register once the account exists (after the magic link or Google). The code waited on
 * this device: it is in no email and no address. Someone new sees the plan on the plan step of setup. Someone whose
 * account was there already is taken to Your plan, which shows it. Renders nothing.
 */
export function CodeSync() {
  const session = useSession()
  const qc = useQueryClient()
  const redeem = useRedeemCode()
  useEffect(() => {
    if (session.status !== 'signedIn') return
    let cancelled = false
    void (async () => {
      const pending = await memory.code()
      if (!pending?.use || cancelled) return
      try {
        await redeem(pending.code)
      } catch (e) {
        // No connection: tried again on the next start. Refused: kept in the field with the reason, for the person.
        if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) return
        await memory.setCode({ code: pending.code, use: false, error: e.message })
      }
      const me = await qc.fetchQuery({ queryKey: queryKeys.me, queryFn: () => api.me() }).catch(() => null)
      if (!cancelled && me?.customer?.legalName) router.push('/plan')
    })()
    return () => {
      cancelled = true
    }
  }, [session.status, qc, redeem])
  return null
}
