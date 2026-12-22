import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Redirect } from 'expo-router'
import { ApiError, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { memory } from '../src/auth/memory'
import { useSession } from '../src/auth/session'
import { ErrorState, Loading } from '../src/components/ui'
import { config, needsSignIn } from '../src/lib/config'
import { useProfile } from '../src/profile/ProfileProvider'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'
import { isFinishing, loadOnboarding, type OnboardingData } from '../src/onboarding/state'

/**
 * Decides where a person belongs. Signed out: /register (or /sign-in on a device that has signed in before). Signed
 * in: back to where they were going (an invite), onboarding for the active profile if it isn't done, else Home.
 */
export default function Gate() {
  const { c } = useTheme()
  const gate = useAuthGate()
  const session = useSession()
  const { activeId, viewing, switchTo } = useProfile()
  const canAsk = session.status === 'signedIn' || session.status === 'none'
  const me = useMe(canAsk)
  const [local, setLocal] = useState<OnboardingData | null | undefined>(undefined)
  const [returnTo, setReturnTo] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    setLocal(undefined)
    void loadOnboarding(activeId).then(setLocal)
  }, [activeId])
  useEffect(() => {
    if (canAsk) void memory.takeReturnTo().then(setReturnTo)
  }, [canAsk])
  useEffect(() => {
    // The stored profile is not yours to open any more.
    if (me.error instanceof ApiError && me.error.forbidden && activeId) void switchTo(null)
  }, [me.error, activeId, switchTo])

  if (gate) return gate
  if (returnTo) return <Redirect href={returnTo as never} />
  if (local === undefined || returnTo === undefined || me.isPending) return <Loading label="Loading Sepia" />
  if (me.error) {
    // Self mode has no sign-in. A refusal there comes from the API's local guard (the local token, or a web address
    // it does not accept), and its message says what to do: show it instead of a sign-in screen that cannot help.
    if (needsSignIn && me.error instanceof ApiError && me.error.unauthorized) return <Redirect href="/sign-in" />
    if (needsSignIn && me.error instanceof ApiError && me.error.forbidden) return <Loading />
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center', padding: space.xl }}>
        <ErrorState error={me.error instanceof ApiError && me.error.status === 0 ? new Error(`Can't reach the Sepia API at ${config.apiUrl}. Is it running?`) : me.error} onRetry={() => void me.refetch()} />
      </View>
    )
  }
  const serverDone = me.data?.customer?.onboardingStep === 'done'
  const midFinish = isFinishing(local, activeId && viewing?.kind === 'dependent' ? 'dependent' : 'self')
  if (serverDone && !midFinish) return <Redirect href="/home" />
  return <Redirect href="/onboarding" />
}
