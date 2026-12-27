import { useCallback, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router, useIsFocused } from 'expo-router'
import { Stack } from 'expo-router/stack'
import { NavigationBar } from 'expo-navigation-bar'
import Animated, { FadeInLeft, FadeInRight, FadeOutLeft, FadeOutRight, useReducedMotion } from 'react-native-reanimated'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys } from '../api'
import { useBack } from '../lib/back'
import { familiesEnabled } from '../lib/config'
import { LogoLockup } from '../components/Logo'
import { Text } from '../components/Text'
import { UnderButtons } from '../components/UnderButtons'
import { useProfile } from '../profile/ProfileProvider'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, space } from '../theme/tokens'
import { ProgressHeader, stepColumn } from './components'
import { placeOf } from './places'
import { AgentScreen, JurisdictionScreen } from './screens/Plan'
import { AuditScreen } from './screens/Audit'
import { ApproveScreen, LetterScreen } from './screens/FirstLetters'
import { LaunchScreen, NotificationsScreen, PlanScreen } from './screens/Finish'
import { NameScreen, WelcomeScreen } from './screens/Hook'
import { AuthorizeScreen, DetailsScreen, EmailsScreen, MailboxScreen } from './screens/Setup'
import { NIGHT, NO_BACK, phaseOf, useOnboardingState, type OnboardingData } from './state'
import { SubjectContext, type Subject } from './subject'

/**
 * The onboarding, after registration: one question per screen, asymmetric slide transitions (in from the right, out
 * to the left; reversed going back), a progress bar with the phase name, and Sepia as the guide. Runs for the active
 * profile: yours, or a dependent's (same flow, their copy, the guardian signs).
 */
export function OnboardingFlow({ initial, auditOnly: onlyAudit = false, userId, profileId, subject }: { initial: Partial<OnboardingData>; auditOnly?: boolean; userId: string; profileId: string | null; subject: Subject }) {
  const ctl = useOnboardingState(initial, userId, profileId, subject.kind, onlyAudit)
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const qc = useQueryClient()
  const reduced = useReducedMotion()
  const { wide, xwide: beside } = useLayout()
  const { household, switchTo } = useProfile()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const step = ctl.data.step
  const index = ctl.steps.indexOf(step)
  const progress = (index + 1) / ctl.steps.length
  const isNight = NIGHT.has(step)
  const focused = useIsFocused()
  const dependent = subject.kind === 'dependent'

  // Android's back button and gesture go one step back, like the arrow. Where there is no arrow they leave the app as usual.
  const goBack = index > 0 && !NO_BACK.has(step) ? ctl.back : undefined
  useBack(goBack)

  const [scanError, setScanError] = useState<string | null>(null)

  const startAudit = useCallback(async () => {
    setScanError(null)
    try {
      qc.setQueryData(queryKeys.peopleSearch, await api.startScan())
    } catch (e) {
      // Already running or already run today: the audit screen shows what there is. Anything else is said there.
      if (!(e instanceof ApiError && (e.code === 'scan_running' || e.code === 'scan_rate_limited'))) setScanError(e instanceof Error ? `The search could not be started: ${e.message}` : 'The search could not be started.')
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
    }
  }, [qc])

  /**
   * The first write to the server: name and place, as soon as both are known. The free audit starts in the same
   * breath, so the next screen shows real results instead of making the person finish setup first. An audit-only
   * install asks for the optional details first: they decide which listings are shown, and in what order.
   */
  const saveProfileAndNext = useCallback(async () => {
    const { legalName, jurisdiction, region, city } = ctl.data
    if (!jurisdiction) return
    setSaving(true)
    setError(null)
    try {
      const me = await api.saveProfile({ legalName: legalName.trim().replace(/\s+/g, ' '), jurisdiction, city: city.trim() || undefined, ...placeOf(jurisdiction, region) })
      qc.setQueryData(queryKeys.me, me)
      void qc.invalidateQueries({ queryKey: queryKeys.household })
      if (!ctl.auditOnly) await startAudit()
      ctl.next()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }, [ctl, qc, startAudit])

  /** Keep the free audit, set up removal later (or never): straight to the dashboard, which shows the results. */
  const auditOnly = useCallback(() => {
    ctl.update({ auditOnly: true, completed: true })
    void qc.invalidateQueries()
    router.replace('/home')
    if (ctl.auditOnly) router.push('/people-search')
  }, [ctl, qc])

  const finish = useCallback(() => {
    ctl.update({ completed: true, auditOnly: false })
    void qc.invalidateQueries()
    // A plan for more than one person: add the others next.
    if (!dependent && ctl.data.plan === 'sepia' && (ctl.data.people ?? 1) > 1 && familiesEnabled && !household) router.replace({ pathname: '/people', params: { create: '1' } })
    else router.replace('/')
  }, [ctl, qc, dependent, household])

  const screen = (() => {
    switch (step) {
      case 'welcome':
        return <WelcomeScreen ctl={ctl} />
      case 'name':
        return <NameScreen ctl={ctl} />
      case 'jurisdiction':
        return <JurisdictionScreen ctl={ctl} saving={saving} onContinue={() => void saveProfileAndNext()} />
      case 'audit':
        return <AuditScreen ctl={ctl} onAuditOnly={auditOnly} scanError={scanError} />
      case 'agent':
        return <AgentScreen ctl={ctl} />
      case 'plan':
        return <PlanScreen ctl={ctl} onAuditOnly={auditOnly} />
      case 'emails':
        return <EmailsScreen ctl={ctl} />
      case 'details':
        return <DetailsScreen ctl={ctl} onDone={ctl.auditOnly ? () => void startAudit().then(ctl.next) : ctl.next} />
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
      case 'launch':
        return <LaunchScreen ctl={ctl} onFinish={finish} />
    }
  })()

  const forward = ctl.direction === 1
  const entering = reduced ? undefined : (forward ? FadeInRight : FadeInLeft).duration(300)
  const exiting = reduced ? undefined : (forward ? FadeOutLeft : FadeOutRight).duration(250)
  const palette = isNight ? night : c

  return (
    <SubjectContext.Provider value={subject}>
      <PaletteOverride palette={palette}>
        <Stack.Screen options={{ statusBarStyle: palette.scheme === 'dark' ? 'light' : 'dark' }} />
        {isNight && focused ? <NavigationBar style="light" /> : null}
        <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: insets.top }}>
          {wide ? (
            // The same place as on the sign-in pages: beside the column where there is room, above it where there is not.
            <View style={beside ? { position: 'absolute', top: insets.top + space.xxxl, left: space.xxxl, zIndex: 1 } : { paddingTop: space.xxl, paddingLeft: space.xxxl, paddingBottom: space.lg }}>
              <LogoLockup height={28} />
            </View>
          ) : null}
          <View style={[stepColumn, beside && { paddingTop: space.xxxl - 10 }]}>
            {dependent ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: 44, borderBottomWidth: 1, borderBottomColor: palette.line }}>
                <Text variant="caption" color={palette.muted} style={{ flex: 1 }} numberOfLines={1}>
                  Setting up {subject.name ?? 'someone you manage'}
                </Text>
                <Pressable
                  role="button"
                  accessibilityLabel="Back to my profile"
                  onPress={async () => {
                    await switchTo(null)
                    router.replace('/')
                  }}
                  style={{ minHeight: 44, justifyContent: 'center' }}
                >
                  <Text variant="caption" color={palette.ink} style={{ textDecorationLine: 'underline' }}>
                    Back to me
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {step !== 'launch' ? <ProgressHeader progress={progress} phase={phaseOf(step)} onBack={goBack} /> : <View style={{ height: 50 }} />}
            {error ? (
              <Text variant="callout" color={palette.danger} role="alert" style={{ paddingTop: space.md }}>
                {error}
              </Text>
            ) : null}
          </View>
          <View style={{ flex: 1, overflow: 'hidden' }}>
            <Animated.View key={step} entering={entering} exiting={exiting} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
              {screen}
            </Animated.View>
          </View>
          <UnderButtons />
        </View>
      </PaletteOverride>
    </SubjectContext.Provider>
  )
}
