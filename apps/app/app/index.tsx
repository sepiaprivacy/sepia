import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Redirect } from 'expo-router'
import { ApiError, useMe } from '../src/api'
import { useSession } from '../src/auth/session'
import { ErrorState, Loading } from '../src/components/ui'
import { config } from '../src/lib/config'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'
import { loadOnboarding, STEPS, type OnboardingData } from '../src/onboarding/state'

/** Decides where a person belongs: onboarding (new, or mid-way) or the dashboard. */
export default function Gate() {
  const { c } = useTheme()
  const session = useSession()
  const [local, setLocal] = useState<OnboardingData | null | undefined>(undefined)
  useEffect(() => {
    void loadOnboarding().then(setLocal)
  }, [])
  const canAsk = session.status === 'signedIn' || session.status === 'none'
  const me = useMe(canAsk)

  if (session.status === 'loading' || local === undefined || (canAsk && me.isPending)) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <Loading label="Loading Broker Hub" />
      </View>
    )
  }
  if (!canAsk) return <Redirect href="/onboarding" />
  if (me.error) {
    if (me.error instanceof ApiError && me.error.unauthorized) return <Redirect href="/onboarding" />
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center', padding: space.xl }}>
        <ErrorState error={me.error instanceof ApiError && me.error.status === 0 ? new Error(`Can't reach the Broker Hub API at ${config.apiUrl}. Is it running?`) : me.error} onRetry={() => void me.refetch()} />
      </View>
    )
  }
  const serverDone = me.data?.customer?.onboardingStep === 'done'
  const midFinish = local && !local.completed && STEPS.indexOf(local.step) >= STEPS.indexOf('notifications')
  if (serverDone && !midFinish) return <Redirect href="/home" />
  return <Redirect href="/onboarding" />
}
