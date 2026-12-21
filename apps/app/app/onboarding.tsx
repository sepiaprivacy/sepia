import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { useMe } from '../src/api'
import { useSession } from '../src/auth/session'
import { Loading } from '../src/components/ui'
import { OnboardingFlow } from '../src/onboarding/Flow'
import { loadOnboarding, stepForServer, type OnboardingData } from '../src/onboarding/state'
import { useTheme } from '../src/theme/ThemeProvider'

/**
 * Resume from this device's saved progress, or from where the server says the account is. The starting point is
 * decided once; after that the flow stays mounted (signing in mid-flow must not restart it).
 */
export default function OnboardingRoute() {
  const { c } = useTheme()
  const session = useSession()
  const canAsk = session.status === 'signedIn' || session.status === 'none'
  const me = useMe(canAsk)
  const [initial, setInitial] = useState<Partial<OnboardingData> | null>(null)
  const meSettled = !canAsk || !me.isPending || !!me.error

  useEffect(() => {
    if (initial || session.status === 'loading' || !meSettled) return
    void loadOnboarding().then((local) => {
      const customer = me.data?.customer
      let start: Partial<OnboardingData> = local ?? {}
      if (!local && customer && customer.onboardingStep !== 'profile') {
        start = { step: stepForServer(customer.onboardingStep), legalName: customer.legalName ?? '', jurisdiction: customer.jurisdiction, city: customer.city ?? '' }
      }
      if (local?.completed) start = { ...local, completed: false, step: 'welcome' }
      setInitial(start)
    })
  }, [initial, session.status, meSettled, me.data])

  if (!initial) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <Loading />
      </View>
    )
  }
  return <OnboardingFlow initial={initial} />
}
