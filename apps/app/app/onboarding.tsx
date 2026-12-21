import { useEffect, useState } from 'react'
import { useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { memory } from '../src/auth/memory'
import { useSession } from '../src/auth/session'
import { Loading } from '../src/components/ui'
import { OnboardingFlow } from '../src/onboarding/Flow'
import { loadOnboarding, stepForServer, type OnboardingData } from '../src/onboarding/state'
import type { Subject } from '../src/onboarding/subject'
import { useProfile } from '../src/profile/ProfileProvider'

/**
 * Onboarding for the active profile, behind registration. Resume from this device's saved progress (per profile), or
 * from where the server says the profile is. The starting point is decided once per profile.
 */
export default function OnboardingRoute() {
  const gate = useAuthGate()
  const session = useSession()
  const { activeId, viewing, meMember, household } = useProfile()
  const canAsk = session.status === 'signedIn' || session.status === 'none'
  const me = useMe(canAsk)
  const [initial, setInitial] = useState<{ for: string | null; data: Partial<OnboardingData> } | null>(null)
  const dependent = !!activeId && viewing?.kind === 'dependent'
  const subject: Subject = {
    kind: dependent ? 'dependent' : 'self',
    name: dependent ? (viewing?.name ?? null) : null,
    relationship: null,
    guardianName: meMember?.name ?? me.data?.user?.name ?? null,
  }
  const meSettled = !canAsk || !me.isPending || !!me.error
  const ready = !gate && meSettled && (!activeId || household !== undefined)

  useEffect(() => {
    if (!ready || initial?.for === activeId) return
    const kind = dependent ? 'dependent' : 'self'
    void Promise.all([loadOnboarding(activeId), memory.intent()]).then(([local, intent]) => {
      const customer = me.data?.customer
      let start: Partial<OnboardingData> = local ?? {}
      if (!local && customer && customer.onboardingStep !== 'profile') {
        start = { step: stepForServer(customer.onboardingStep, kind), legalName: customer.legalName ?? '', jurisdiction: customer.jurisdiction, city: customer.city ?? '' }
      }
      if (local?.completed) start = { ...local, completed: false, step: 'welcome' }
      // A dependent's legal name was given when they were added; the registration intent preselects a plan.
      if (!start.legalName) start.legalName = (dependent ? viewing?.name : customer?.legalName) ?? ''
      if (!start.plan && intent) start.plan = intent === 'audit' ? 'free' : intent === 'family' ? 'family' : 'sepia'
      setInitial({ for: activeId, data: start })
    })
  }, [ready, initial, activeId, dependent, viewing, me.data])

  if (gate) return gate
  if (!initial || initial.for !== activeId) return <Loading />
  return <OnboardingFlow key={activeId ?? 'self'} initial={initial.data} profileId={activeId} subject={subject} />
}
