import { useCallback, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { FadeInLeft, FadeInRight, FadeOutLeft, FadeOutRight, useReducedMotion } from 'react-native-reanimated'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys } from '../api'
import { familiesEnabled } from '../lib/config'
import { Text } from '../components/Text'
import { useProfile } from '../profile/ProfileProvider'
import { PaletteOverride, useTheme } from '../theme/ThemeProvider'
import { night, radius, space } from '../theme/tokens'
import { ProgressHeader } from './components'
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
  const { household, switchTo } = useProfile()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const step = ctl.data.step
  const index = ctl.steps.indexOf(step)
  const progress = (index + 1) / ctl.steps.length
  const isNight = NIGHT.has(step)
  const dependent = subject.kind === 'dependent'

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
    // Chose Sepia Family: set up the household next.
    if (!dependent && ctl.data.plan === 'family' && familiesEnabled && !household) router.replace({ pathname: '/family', params: { create: '1' } })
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
        <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: insets.top }}>
          <View style={{ paddingHorizontal: space.lg, width: '100%', maxWidth: 640, alignSelf: 'center' }}>
            {dependent ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm, paddingVertical: 6, paddingHorizontal: space.md, borderRadius: radius.sm, backgroundColor: palette.brandSoft, alignSelf: 'center' }}>
                <Ionicons name="people-outline" size={15} color={palette.brand} />
                <Text variant="caption" color={palette.brand} style={{ fontWeight: '600' }}>
                  Setting up {subject.name ?? 'a family member'}
                </Text>
                <Pressable
                  role="button"
                  accessibilityLabel="Back to my profile"
                  hitSlop={8}
                  onPress={async () => {
                    await switchTo(null)
                    router.replace('/')
                  }}
                >
                  <Text variant="caption" color={palette.ink} style={{ textDecorationLine: 'underline' }}>
                    Back to me
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {step !== 'launch' ? <ProgressHeader progress={progress} phase={phaseOf(step)} onBack={index > 0 && !NO_BACK.has(step) ? ctl.back : undefined} /> : <View style={{ height: 44 }} />}
            {error ? (
              <View role="alert" style={{ padding: space.sm }}>
                <Text variant="callout" tone="danger" center>
                  {error}
                </Text>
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
    </SubjectContext.Provider>
  )
}
