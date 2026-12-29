import { useEffect, useState } from 'react'
import { Redirect, useLocalSearchParams } from 'expo-router'
import { useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { memory } from '../src/auth/memory'
import { useSession } from '../src/auth/session'
import { Loading } from '../src/components/ui'
import { OnPaper } from '../src/ink/Frame'
import { OnboardingFlow } from '../src/onboarding/Flow'
import { isFinishing, loadOnboarding, reconcile, stepForServer, type OnboardingData } from '../src/onboarding/state'
import type { Subject } from '../src/onboarding/subject'
import { useProfile } from '../src/profile/ProfileProvider'

/**
 * Onboarding for the active profile, behind registration. Resume from this device's saved progress (kept per account
 * and per profile), as far as the server agrees with it, or from where the server says the profile is. The starting
 * point is decided once per profile.
 *
 * Someone whose setup is finished has nothing to do here and goes to their dashboard, whatever link brought them.
 */
export default function OnboardingRoute() {
  const gate = useAuthGate()
  const session = useSession()
  const { activeId, viewing, meMember, household } = useProfile()
  // They come from the plan page: what is on, and until when, was just read there.
  const asked = useLocalSearchParams<{ plan?: string; step?: string }>()
  const planSeen = asked.plan === 'seen'
  const canAsk = session.status === 'signedIn' || session.status === 'none'
  const me = useMe(canAsk)
  const [initial, setInitial] = useState<{ for: string | null; data: Partial<OnboardingData>; done: boolean } | null>(null)
  const dependent = !!activeId && viewing?.kind === 'dependent'
  const subject: Subject = {
    kind: dependent ? 'dependent' : 'self',
    name: dependent ? (viewing?.name ?? null) : null,
    relationship: null,
    guardianName: meMember?.name ?? me.data?.user?.name ?? null,
  }
  const meSettled = !canAsk || !me.isPending || !!me.error
  const ready = !gate && meSettled && (!activeId || household !== undefined)
  // Whose device memory this is: never shared between two accounts on one browser.
  const userId = me.data?.user?.id ?? 'local'
  const auditOnly = me.data?.auditOnly === true

  useEffect(() => {
    if (!ready || initial?.for === activeId) return
    const kind = dependent ? 'dependent' : 'self'
    void Promise.all([loadOnboarding(userId, activeId), memory.intent(), memory.people()]).then(([saved, intent, people]) => {
      const customer = me.data?.customer
      const server = customer?.onboardingStep ?? null
      const local = reconcile(saved, server, kind, auditOnly)
      // Finished on the server, and not in the middle of the closing screens on this device: nothing to set up.
      const done = server === 'done' && !isFinishing(local, kind, auditOnly)
      let start: Partial<OnboardingData> = local ?? {}
      if (!local && customer && server && server !== 'profile') {
        start = { step: auditOnly ? 'audit' : stepForServer(server, kind), legalName: customer.legalName ?? '', jurisdiction: customer.jurisdiction, region: customer.region, city: customer.city ?? '' }
      }
      // Came back to carry on after keeping the audit only: pick up where removal starts.
      if (local?.completed && local.auditOnly) start = { ...local, completed: false, auditOnly: false, step: auditOnly ? 'audit' : 'agent' }
      // What the server has saved wins over what was typed on this device.
      if (customer?.legalName) start.legalName = customer.legalName
      else if (!start.legalName) start.legalName = (dependent ? viewing?.name : null) ?? ''
      if (customer?.jurisdiction) Object.assign(start, { jurisdiction: customer.jurisdiction, region: customer.region })
      if (!start.plan && intent) start.plan = intent === 'audit' ? 'free' : 'sepia'
      // Home names the one step that is left, and leads straight to it, as far as the server is there.
      if (asked.step === 'authorize' && server === 'authorize' && !auditOnly) start = { ...start, step: 'authorize', auditOnly: false, completed: false }
      if (!start.people) start.people = people ?? (intent === 'people' ? 2 : null)
      setInitial({ for: activeId, data: start, done })
    })
  }, [ready, initial, activeId, dependent, viewing, me.data, userId, auditOnly])

  if (gate) return gate
  if (!initial || initial.for !== activeId) {
    return (
      <OnPaper>
        <Loading />
      </OnPaper>
    )
  }
  if (initial.done) return <Redirect href="/home" />
  return <OnboardingFlow key={`${userId}:${activeId ?? 'self'}`} initial={initial.data} auditOnly={auditOnly} planSeen={planSeen} userId={userId} profileId={activeId} subject={subject} />
}
