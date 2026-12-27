import { useCallback, useMemo, useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys } from '../api'
import { useBack } from '../lib/back'
import { familiesEnabled } from '../lib/config'
import { Text } from '../components/Text'
import { OnPaper, ProgressContext, type Progress } from '../ink/Frame'
import { useProfile } from '../profile/ProfileProvider'
import { space } from '../theme/tokens'
import { placeOf } from './places'
import { AgentScreen, JurisdictionScreen } from './screens/Plan'
import { AuditScreen } from './screens/Audit'
import { ApproveScreen, LetterScreen } from './screens/FirstLetters'
import { LaunchScreen, NotificationsScreen, PlanScreen } from './screens/Finish'
import { NameScreen, WelcomeScreen } from './screens/Hook'
import { AuthorizeScreen, DetailsScreen, EmailsScreen, MailboxScreen } from './screens/Setup'
import { NO_BACK, phaseOf, phasesOf, useOnboardingState, type OnboardingData } from './state'
import { SubjectContext, type Subject } from './subject'

/**
 * The onboarding, after registration: one question per screen, each in the frame sign-up has (src/ink/Frame.tsx), with
 * the phases in its bar. The words of a step fade in; the picture on the ink carries on from the step before. Runs for
 * the active profile: yours, or a dependent's (same flow, their copy, the guardian signs).
 */
export function OnboardingFlow({ initial, auditOnly: onlyAudit = false, planSeen = false, userId, profileId, subject }: { initial: Partial<OnboardingData>; auditOnly?: boolean; planSeen?: boolean; userId: string; profileId: string | null; subject: Subject }) {
  const ctl = useOnboardingState(initial, userId, profileId, subject.kind, onlyAudit)
  const qc = useQueryClient()
  const { household, switchTo } = useProfile()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const step = ctl.data.step
  const index = ctl.steps.indexOf(step)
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

  const finish = useCallback(
    (addOthers = false) => {
      ctl.update({ completed: true, auditOnly: false })
      void qc.invalidateQueries()
      if (addOthers) router.replace({ pathname: '/people', params: { create: '1' } })
      else router.replace('/')
    },
    [ctl, qc],
  )
  // A plan for more than one person: adding the others is offered at the end.
  const others = !dependent && ctl.data.plan === 'sepia' && (ctl.data.people ?? 1) > 1 && familiesEnabled && !household

  const screen = (() => {
    switch (step) {
      case 'welcome':
        return <WelcomeScreen ctl={ctl} />
      case 'name':
        return <NameScreen ctl={ctl} />
      case 'jurisdiction':
        return <JurisdictionScreen ctl={ctl} saving={saving} error={error} onContinue={() => void saveProfileAndNext()} />
      case 'audit':
        return <AuditScreen ctl={ctl} onAuditOnly={auditOnly} scanError={scanError} />
      case 'agent':
        return <AgentScreen ctl={ctl} planSeen={planSeen} />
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
        return <LaunchScreen ctl={ctl} onFinish={() => finish()} {...(others ? { onOthers: () => finish(true) } : {})} />
    }
  })()

  const notice = dependent ? <SetupFor name={subject.name} onLeave={() => void switchTo(null).then(() => router.replace('/'))} /> : null
  const phases = useMemo(() => phasesOf(ctl.steps), [ctl.steps.join()])
  const progress: Progress = { phases, phase: phaseOf(step), done: (index + 1) / ctl.steps.length, onBack: goBack, notice }

  return (
    // Around the steps and not only in their frame: they take colours of their own from the theme.
    <OnPaper>
      <SubjectContext.Provider value={subject}>
        <ProgressContext.Provider value={progress}>
          {/* Another step is another page: it starts at its top. */}
          <View key={step} style={{ flex: 1 }}>
            {screen}
          </View>
        </ProgressContext.Provider>
      </SubjectContext.Provider>
    </OnPaper>
  )
}

/** Above every step of somebody else's setup: whose it is, and the way back to one's own. */
function SetupFor({ name, onLeave }: { name: string | null; onLeave: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: 44 }}>
      <Text variant="caption" tone="muted" style={{ flex: 1 }} numberOfLines={1}>
        Setting up {name ?? 'someone you manage'}
      </Text>
      <Pressable role="button" accessibilityLabel="Back to my profile" onPress={onLeave} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
          Back to me
        </Text>
      </Pressable>
    </View>
  )
}
