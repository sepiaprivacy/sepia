import { useEffect } from 'react'
import { router } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys } from '../api'
import { rules } from '../billing/rules'
import { pendingCodeKey, useRedeemCode } from '../billing/useRedeemCode'
import { memory } from './memory'
import { useSession } from './session'

/**
 * Uses the access code typed on /register once the account exists (after the magic link or Google). The code waited on
 * this device: it is in no email and no address. It is used only for the person who typed it (memory.codeFor). Someone new sees the plan on the plan step of setup. Someone whose
 * account was there already is taken to Your plan, which shows it. Renders nothing.
 */
export function CodeSync() {
  const session = useSession()
  const qc = useQueryClient()
  const redeem = useRedeemCode()
  useEffect(() => {
    const email = session.email
    if (!rules.codes || session.status !== 'signedIn' || !email) return
    let cancelled = false
    void (async () => {
      const code = await memory.codeFor(email)
      if (!code || cancelled) return
      try {
        await redeem(code)
      } catch (e) {
        // No connection: tried again on the next start, for this account. Refused: kept in the field with the reason.
        if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) return void (await memory.setCode({ code, use: true }, { email }))
        await memory.setCode({ code, use: false, error: e.message })
        void qc.invalidateQueries({ queryKey: pendingCodeKey })
      }
      const me = await qc.fetchQuery({ queryKey: queryKeys.me, queryFn: () => api.me() }).catch(() => null)
      if (!cancelled && me?.customer?.legalName) router.push('/plan')
    })()
    return () => {
      cancelled = true
    }
  }, [session.status, session.email, qc, redeem])
  return null
}
