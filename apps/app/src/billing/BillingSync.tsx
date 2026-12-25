import { useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useMe } from '../api'
import { useSession } from '../auth/session'
import { PLAN_RANK, watchStore, type PaidPlan } from './index'
import { openPurchase } from './openPurchase'
import { billingKeys, useBilling } from './useBilling'

/**
 * Phones only. A purchase can end after the person has left: a parent approves it, a slow card answers, the connection
 * comes back. While one is open for this account the store is asked at every start, and whenever the store knows more
 * than the API, the API is told to look. Coming back to the app reads the plan again. Renders nothing.
 */
export function BillingSync() {
  const { status } = useSession()
  const signedIn = Platform.OS !== 'web' && status === 'signedIn'
  const me = useMe(signedIn)
  const userId = me.data?.user?.id ?? null
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const b = useBilling({ store: signedIn && open })
  const latest = useRef(b)
  latest.current = b

  useEffect(() => {
    if (!signedIn || !userId) return setOpen(false)
    const look = () => void openPurchase.for(userId).then(setOpen)
    look()
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return
      look()
      void qc.invalidateQueries({ queryKey: billingKeys.status })
    })
    return () => sub.remove()
  }, [signedIn, userId, qc])

  useEffect(() => {
    if (!signedIn || !userId) return
    let asked = ''
    watchStore((plan: 'free' | PaidPlan) => {
      const s = latest.current.status
      if (!s || s.source === 'code' ? plan === 'free' : PLAN_RANK[plan] <= PLAN_RANK[s.plan]) return
      // Once per news: a test purchase that is no plan here would otherwise be asked about again and again.
      const news = `${userId}:${plan}`
      if (asked === news) return
      asked = news
      void latest.current
        .sync()
        .then((now) => (PLAN_RANK[now.plan] >= PLAN_RANK[plan] && now.source !== 'code' ? openPurchase.set(null) : undefined))
        .catch(() => {
          asked = ''
        })
    })
  }, [signedIn, userId])
  return null
}
