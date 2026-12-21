import { useCallback, useState } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router } from 'expo-router'
import Animated, { FadeInLeft, FadeInRight, FadeOutLeft, FadeOutRight, useReducedMotion } from 'react-native-reanimated'
import { useQueryClient } from '@tanstack/react-query'
import { api, queryKeys } from '../api'
import { needsSignIn } from '../lib/config'
import { PaletteOverride, useTheme } from '../theme/ThemeProvider'
import { night, space } from '../theme/tokens'
import { ProgressHeader } from './components'
import { AgentScreen, JurisdictionScreen, placeOf } from './screens/Plan'
import { EmailAgeScreen, FootprintScreen, RevealScreen } from './screens/Confront'
import { ApproveScreen, LetterScreen } from './screens/FirstLetters'
import { LaunchScreen, NotificationsScreen, PlanScreen } from './screens/Finish'
import { NameScreen, WelcomeScreen } from './screens/Hook'
import { AccountScreen, AuthorizeScreen, EmailsScreen, MailboxScreen } from './screens/Setup'
import { NIGHT, NO_BACK, phaseOf, STEPS, useOnboardingState, type OnboardingData } from './state'

/**
 * The onboarding: one question per screen, asymmetric slide transitions (in from the right, out to the left; reversed
 * going back), a progress bar with the phase name, and Sepia as the guide.
 */
export function OnboardingFlow({ initial }: { initial: Partial<OnboardingData> }) {
  const ctl = useOnboardingState(initial)
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const qc = useQueryClient()
  const reduced = useReducedMotion()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const step = ctl.data.step
  const index = STEPS.indexOf(step)
  const progress = (index + 1) / STEPS.length
  const isNight = NIGHT.has(step)

  /** First write to the server: name and place. Called once the person can be identified. */
  const saveProfileAndNext = useCallback(async () => {
    const { legalName, jurisdiction, city } = ctl.data
    if (!jurisdiction) return
    setSaving(true)
    setError(null)
    try {
      const me = await api.saveProfile({ legalName: legalName.trim().replace(/\s+/g, ' '), jurisdiction, city: city.trim() || undefined, ...placeOf(jurisdiction) })
      qc.setQueryData(queryKeys.me, me)
      ctl.next()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }, [ctl, qc])

  const finish = useCallback(() => {
    ctl.update({ completed: true })
    void qc.invalidateQueries()
    router.replace('/')
  }, [ctl, qc])

  const screen = (() => {
    switch (step) {
      case 'welcome':
        return <WelcomeScreen ctl={ctl} />
      case 'name':
        return <NameScreen ctl={ctl} />
      case 'quizEmailAge':
        return <EmailAgeScreen ctl={ctl} />
      case 'quizFootprint':
        return <FootprintScreen ctl={ctl} />
      case 'reveal':
        return <RevealScreen ctl={ctl} />
      case 'agent':
        return <AgentScreen ctl={ctl} />
      case 'jurisdiction':
        return <JurisdictionScreen ctl={ctl} saving={saving} onContinue={needsSignIn ? ctl.next : () => void saveProfileAndNext()} />
      case 'account':
        return <AccountScreen ctl={ctl} saving={saving} onSignedIn={() => void saveProfileAndNext()} />
      case 'emails':
        return <EmailsScreen ctl={ctl} />
      case 'authorize':
        return <AuthorizeScreen ctl={ctl} />
      case 'mailbox':
        return <MailboxScreen ctl={ctl} />
      case 'letter':
        return <LetterScreen ctl={ctl} />
      case 'approve':
        return <ApproveScreen ctl={ctl} />
      case 'notifications':
        return <NotificationsScreen ctl={ctl} />
      case 'plan':
        return <PlanScreen ctl={ctl} />
      case 'launch':
        return <LaunchScreen ctl={ctl} onFinish={finish} />
    }
  })()

  const forward = ctl.direction === 1
  const entering = reduced ? undefined : (forward ? FadeInRight : FadeInLeft).duration(300)
  const exiting = reduced ? undefined : (forward ? FadeOutLeft : FadeOutRight).duration(250)
  const palette = isNight ? night : c

  return (
    <PaletteOverride palette={palette}>
      <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: insets.top }}>
        <View style={{ paddingHorizontal: space.lg, width: '100%', maxWidth: 640, alignSelf: 'center' }}>
          {step !== 'launch' ? <ProgressHeader progress={progress} phase={phaseOf(step)} onBack={index > 0 && !NO_BACK.has(step) ? ctl.back : undefined} /> : <View style={{ height: 44 }} />}
          {error ? (
            <View role="alert" style={{ padding: space.sm }}>
              <Animated.Text style={{ color: palette.danger, textAlign: 'center' }}>{error}</Animated.Text>
            </View>
          ) : null}
        </View>
        <View style={{ flex: 1, overflow: 'hidden' }}>
          <Animated.View key={step} entering={entering} exiting={exiting} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
            {screen}
          </Animated.View>
        </View>
      </View>
    </PaletteOverride>
  )
}
