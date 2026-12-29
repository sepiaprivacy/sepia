import { useState } from 'react'
import { Linking, Platform, View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { MAX_PEOPLE } from '@sepia/core'
import { api, queryKeys, useDashboard, useMarketingConsent, useMe, usePeopleSearch, useRefresh } from '../../src/api'
import { mockAuth } from '../../src/api/mock'
import { setActiveProfile } from '../../src/api/profile'
import { Radio } from '../../src/asks/Radio'
import { useSession } from '../../src/auth/session'
import { ANYBODY } from '@sepia/brand'
import { boughtLine, nameOf, paymentFailed, renewalUnpaid } from '../../src/billing/offer'
import { rules } from '../../src/billing/rules'
import { sourceAt, useBilling } from '../../src/billing/useBilling'
import { useStanding } from '../../src/billing/useStanding'
import { useWebAnswer } from '../../src/case/web'
import { Disclosure } from '../../src/components/Disclosure'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, Button, Link, Notice, Row, Rows, Section, Segmented, Toggle } from '../../src/components/ui'
import { Wrong } from '../../src/frame/Answered'
import { webWords } from '../../src/lib/case'
import { config, familiesEnabled } from '../../src/lib/config'
import { longDate } from '../../src/lib/format'
import { haptics } from '../../src/lib/haptics'
import { NATIVE } from '../../src/lib/platform'
import { disablePush, enablePush, pushAvailable, pushStatus } from '../../src/lib/push'
import { listed, num, onDay } from '../../src/lib/say'
import { kv } from '../../src/lib/storage'
import { agentStanding, AUDIT_ONLY_NOTE, auditEmails, householdLine } from '../../src/lib/words'
import { clearAllOnboarding } from '../../src/onboarding/state'
import { People } from '../../src/profile/People'
import { memberFirstName, useProfile } from '../../src/profile/ProfileProvider'
import { useLayout, useTheme, type SchemePref } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'
import { DiscreetChoice, MailTrouble, NeedsOnly, PaceChoices, useChoices, useUpdatesOn } from '../../src/updates/Choices'
import { paceLabel, paceSaid } from '../../src/updates/words'

/** How do you work and write to me, and who and what do I pay for? */
export default function Settings() {
  const { pref, setPref } = useTheme()
  const { wide } = useLayout()
  const qc = useQueryClient()
  const session = useSession()
  const { household, viewing, activeId, switchTo } = useProfile()
  const viewingName = activeId && viewing ? memberFirstName(viewing) : null
  const me = useMe()
  const dash = useDashboard()
  const billing = useBilling()
  const alerts = pushAvailable()
  const customer = me.data?.customer
  const paused = customer?.status === 'paused' || dash.data?.agent.status === 'paused'
  const revoked = customer?.authorizationRevokedAt != null
  const stopped = customer?.stoppedByPersonAt != null
  // Before setup is done there is nothing at work: say so, and offer nothing to pause.
  const notSetUp = customer?.onboardingStep !== 'done' && !stopped && !revoked
  const standing = useStanding()
  const search = usePeopleSearch().data
  const updatesOn = useUpdatesOn()
  const { now: choices } = useChoices()
  const [pace, setPace] = useState(false)
  const sent = (dash.data?.totals.contacted ?? 0) > 0
  const agent = agentStanding({ ...standing, setUp: !notSetUp, stopped, revoked, paused, sent }, viewingName)
  const hosted = config.mode !== 'self'
  const auditOnly = me.data?.auditOnly === true
  if (me.isPending) return <Screen top={<People />} title="One moment." />
  const plan = billing.status
  const own = !viewingName
  const signIn = me.data?.user?.email ?? session.email
  // The page says which way we work, as it is in force.
  const asks = search?.mode === 'approve'
  const title = auditOnly ? 'Sepia only searches here.' : stopped || revoked || standing.noPlan || notSetUp ? `${agent.label}.` : paused ? 'Everything is paused.' : asks ? `Sepia asks you before each removal${viewingName ? ` for ${viewingName}` : ''}.` : `Sepia works${viewingName ? ` for ${viewingName}` : ''} without asking first.`
  const lead = auditOnly ? AUDIT_ONLY_NOTE : stopped || revoked || standing.noPlan || notSetUp ? agent.detail : undefined

  return (
    <Screen
      top={<People />}
      title={title}
      lead={lead}
      onRefresh={NATIVE ? () => Promise.all([me.refetch(), dash.refetch(), qc.invalidateQueries({ queryKey: queryKeys.sessions }), qc.invalidateQueries({ queryKey: ['push-status'] })]) : undefined}
    >
      {auditOnly || stopped || revoked || notSetUp ? (
        revoked && !stopped ? <Link label="Read it and sign again" onPress={() => router.push('/authorization')} /> : notSetUp && !standing.noPlan && !auditOnly ? <Button label="Finish setup" onPress={() => router.push('/onboarding')} style={{ alignSelf: 'flex-start' }} /> : null
      ) : (
        <Level paused={paused} asks={asks} what={agent.detail} />
      )}
      {/* The text they signed says that it can be taken back in Settings. */}
      {hosted && !auditOnly && !stopped && !revoked && customer?.authorizedAt ? <Link quiet label={`Take back ${viewingName ? `the permission for ${viewingName}` : 'your permission'}`} says="Read what was signed, and take the permission back" onPress={() => router.push('/authorization')} style={{ marginTop: wide ? -30 : -22 }} /> : null}
      {search?.case?.web ? <Engines web={search.case.web} name={viewingName} /> : null}

      {hosted && own ? (
        <Section title="How we write to you">
          <MailTrouble />
          <Rows>
            {updatesOn ? (
              <Row role="button" label="Email" detail={choices?.email === false ? 'No updates. Everything stands under What’s new.' : `${paceLabel(choices?.pace)}. ${standing.noPlan && !sent ? auditEmails : paceSaid(choices, false)}`} value={pace ? 'Close' : 'Change'} accessibilityLabel="How often we email you. Change it" onPress={() => setPace(!pace)}>
                {pace ? <PaceChoices /> : null}
              </Row>
            ) : (
              <NeedsOnly />
            )}
            {alerts ? <PhoneAlerts /> : null}
            <DiscreetChoice />
          </Rows>
          <Link label="Every message we wrote you" onPress={() => router.push('/messages')} style={{ marginTop: -4 }} />
        </Section>
      ) : (
        <Section title={hosted ? 'How we write to you' : 'Email and alerts'}>
          <Text tone="muted">{hosted ? `What happens for ${viewingName} is part of your own updates. Change how often on your own page.` : 'You run Sepia yourself, so it emails you nothing. What needs you stands on Home, and everything else under What’s new.'}</Text>
          {alerts ? (
            <Rows>
              <PhoneAlerts />
            </Rows>
          ) : null}
        </Section>
      )}

      {familiesEnabled ? (
        <Section title="People">
          <Rows>
            {household ? (
              <>
                {household.members.filter((m) => m.status === 'active' && m.canManage && m.name).map((m) => (
                  <Row key={m.profileId} label={m.isMe ? 'You' : m.name!} detail={m.covered === false ? 'No place on the plan. Nothing new is sent.' : m.onboardingStep && m.onboardingStep !== 'done' ? 'Not set up yet' : m.isMe ? m.name! : 'You look after this person and sign for them.'} />
                ))}
                <Row label={household.name} detail={`${householdLine(household.members)}${household.removed?.length ? ` ${household.removed.length} removed, and their data is still held.` : ''}`} value="Manage" accessibilityLabel="Manage the people on your plan" onPress={() => router.push('/people')} />
              </>
            ) : (
              <Row label="Only you" detail={`One plan covers up to ${MAX_PEOPLE} people. ${ANYBODY}`} value="Add someone" onPress={() => router.push('/people')} />
            )}
          </Rows>
        </Section>
      ) : null}

      {hosted && own ? (
        <Section title="Your plan">
          <Rows>
            <Row
              label={!plan ? 'Loading…' : plan.mode === 'beta' ? 'Free during the beta' : plan.plan === 'free' ? (plan.coveredBy === 'household' ? 'Covered by a plan you share' : renewalUnpaid(plan) ? 'Your plan has stopped' : 'Free audit: no plan') : nameOf(plan.people)}
              detail={
                !plan
                  ? undefined
                  : plan.mode === 'beta'
                    ? 'Removal is on and nothing is charged.'
                    : plan.plan === 'free'
                      ? plan.removal
                        ? 'Removal is on for you.'
                        : renewalUnpaid(plan)
                        ? 'Its renewal has not been paid.'
                        : plan.forSale || !rules.codes
                          ? 'Sepia searches and reports. Letters and opt-outs need a plan.'
                          : 'Sepia searches and reports. Letters and opt-outs need a plan, and a code gives one.'
                      : plan.source === 'code'
                        ? `Free until ${longDate(plan.expiresAt)}${rules.codes ? ', from your code' : ''}.${plan.bought ? ` ${boughtLine(plan.bought)}` : ''}`
                      : plan.status === 'billing_issue'
                        ? paymentFailed(plan, Platform.OS, sourceAt(plan.source ?? 'other'))
                        : plan.willRenew
                          ? `Renews ${plan.expiresAt ? longDate(plan.expiresAt) : 'automatically'}.`
                          : plan.expiresAt
                            ? `Ends ${longDate(plan.expiresAt)}. It does not renew.`
                            : 'It does not renew.'
              }
              value="Manage"
              accessibilityLabel="Manage plan"
              onPress={() => router.push('/plan')}
            />
          </Rows>
        </Section>
      ) : null}

      <Section title={own && hosted ? 'This account' : 'This app'}>
        <View style={{ gap: 18 }}>
          {hosted && own && signIn ? (
            <View style={{ gap: 3 }}>
              <Text variant="item" selectable>
                {signIn}
              </Text>
              <Text variant="small" tone="muted">
                You sign in with this one.
              </Text>
            </View>
          ) : null}
          {hosted && own && session.status === 'signedIn' ? <Devices /> : null}
          <View style={{ gap: 2 }}>
            <Text variant="item">Light or dark</Text>
            <Segmented
              label="Light or dark"
              value={pref}
              onChange={(p: SchemePref) => setPref(p)}
              options={[
                { id: 'system', label: `As the ${NATIVE ? 'phone' : 'computer'}` },
                { id: 'light', label: 'Light' },
                { id: 'dark', label: 'Dark' },
              ]}
            />
          </View>
          {hosted && own ? <ProductUpdates /> : null}
        </View>
        <Actions>
          <Link label="Help and contact" onPress={() => router.push('/help')} />
          {viewingName ? <Link role="button" label="Back to my own page" onPress={() => void switchTo(null)} /> : null}
          {session.status === 'signedIn' ? (
            <Link
              role="button"
              label="Sign out"
              onPress={async () => {
                await session.signOut()
                router.replace('/')
              }}
            />
          ) : null}
          {/* The store listing and our own page about deleting send people to Settings for it. */}
          <Link quiet label={viewingName ? `Delete ${viewingName}’s data` : 'Delete my account'} onPress={() => router.push(activeId ? { pathname: '/delete-account', params: { profile: activeId } } : '/delete-account')} />
          {config.mock ? (
            <Link
              role="button"
              quiet
              label="Reset demo data"
              onPress={async () => {
                await mockAuth.reset()
                await clearAllOnboarding()
                await setActiveProfile(null)
                await kv.remove('sepia.hasAccount')
                qc.clear()
                router.replace('/')
              }}
            />
          ) : null}
        </Actions>
        {/* A customer has no use for a server address. Someone running their own does. */}
        {config.mock || !hosted ? (
          <Text variant="small" tone="muted">
            {config.mock ? 'Made-up data.' : config.apiUrl}
          </Text>
        ) : null}
      </Section>
    </Screen>
  )
}

/** At work, or paused. The kept words say what each does. */
function Level({ paused, asks, what }: { paused: boolean; asks: boolean; what: string }) {
  const refresh = useRefresh()
  const change = useMutation({
    mutationFn: (pause: boolean) => (pause ? api.pauseAgent() : api.resumeAgent()),
    onSuccess: () => {
      haptics.success()
      void refresh()
    },
  })
  const run = useMutation({ mutationFn: () => api.runAgent(), onSuccess: () => void refresh() })
  const value = change.isPending ? (change.variables ? 'pause' : 'work') : paused ? 'pause' : 'work'
  return (
    <View style={{ gap: 12 }}>
      <Radio
        label="How Sepia works"
        value={value}
        onChange={(v) => change.mutate(v === 'pause')}
        options={[
          { id: 'work', label: asks ? 'Ask me before each removal' : 'At work', detail: asks ? `Letters go out by themselves. Each page waits for your yes.${paused ? '' : ` ${what === 'Sends letters, reads replies and follows up.' ? '' : what}`}`.trim() : paused ? 'Letters, replies, forms and searches.' : what },
          { id: 'pause', label: 'Pause', detail: 'Nothing is sent or searched until you start it again. Companies may still answer what was sent.' },
        ]}
      />
      <Wrong error={change.error} />
      {!paused && config.mode === 'self' ? <Link role="button" quiet label="Check for new mail and letters now" busy={run.isPending} onPress={() => run.mutate()} /> : null}
    </View>
  )
}

/** Search engines, only where some may be asked and only after a yes. */
function Engines({ web, name }: { web: NonNullable<NonNullable<ReturnType<typeof usePeopleSearch>['data']>['case']>['web']; name: string | null }) {
  const save = useWebAnswer()
  if (!web) return null
  const words = webWords(web, name)
  const on = save.isPending ? !!save.variables : web.answer === true
  return (
    <Section title="Search engines">
      <Rows>
        <Row label={`Ask ${listed(web.engines)} too`} detail={`${on ? 'On' : 'Off'}. ${words.text}`} trailing={<Toggle value={on} disabled={save.isPending} onChange={(v) => save.mutate(v)} label={on ? 'Stop asking search engines' : 'Ask search engines too'} />} />
      </Rows>
      <Wrong error={save.error} />
    </Section>
  )
}

/**
 * Alerts on this phone. Asked for only here and at the end of setup, after saying what they are; never by the app
 * itself. Once refused, a phone does not ask again, so the button leads to where it can be changed.
 */
function PhoneAlerts() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['push-status'], queryFn: pushStatus, staleTime: 0 })
  const [failed, setFailed] = useState(false)
  const change = useMutation({
    mutationFn: async (on: boolean) => {
      setFailed(false)
      if (!on) return void (await disablePush())
      if ((await enablePush()) === 'failed') setFailed(true)
      else haptics.success()
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['push-status'] }),
  })
  const { now, set } = useChoices()
  // A result is told with the update about it: while there are none, neither is there an alert.
  const updatesOn = useUpdatesOn()
  const on = status.data === 'on'
  const blocked = status.data === 'blocked'
  const kinds = now?.push
  return (
    <Row
      label="Alerts on this phone"
      detail={blocked ? 'Blocked in your phone’s settings. Email still reaches you.' : 'Between 9:00 and 20:00, at most one a day of each kind. It never shows names, companies or pages.'}
      trailing={blocked ? undefined : <Toggle value={on} disabled={status.isPending || change.isPending} onChange={(v) => change.mutate(v)} label={on ? 'Turn off alerts on this phone' : 'Turn on alerts on this phone'} />}
    >
      {blocked ? <Button label="Open phone settings" size="sm" variant="secondary" onPress={() => void Linking.openSettings()} style={{ alignSelf: 'flex-start' }} /> : null}
      {on && kinds ? (
        <View style={{ gap: space.md }}>
          <Kind label="When something needs you" text="Something in your account needs you." on={kinds.needsYou} onChange={(needsYou) => set.mutate({ push: { needsYou } })} />
          {updatesOn ? <Kind label="When there is a result" text="There is a result to see." on={kinds.results} onChange={(results) => set.mutate({ push: { results } })} /> : null}
          {now?.discreet ? (
            <Text variant="small" tone="muted">
              Discreet emails are on, so an alert says only: “You have an update.”
            </Text>
          ) : null}
        </View>
      ) : null}
      {failed ? <Notice tone="warn">Alerts are allowed, but this phone could not be registered. Try again later. Email still reaches you.</Notice> : null}
    </Row>
  )
}

/** One kind of alert, with the exact words it shows. The choice is the login's, for every phone it is on. */
function Kind({ label, text, on, onChange }: { label: string; text: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.lg, alignItems: 'flex-start' }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="small">{label}</Text>
        <Text variant="small" tone="muted">
          “{text}”
        </Text>
      </View>
      <Toggle value={on} onChange={onChange} label={`${label}: ${on ? 'on' : 'off'}`} />
    </View>
  )
}

/** Where the account is signed in, and one button to sign every other device out. */
function Devices() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: queryKeys.sessions, queryFn: () => api.sessions() })
  const end = useMutation({
    mutationFn: () => api.signOutEverywhere(),
    onSuccess: () => {
      haptics.success()
      void qc.invalidateQueries({ queryKey: queryKeys.sessions })
    },
  })
  const others = q.data?.filter((x) => !x.current).length ?? 0
  const [open, setOpen] = useState(false)
  const here = q.data?.find((x) => x.current)
  return (
    <View style={{ gap: 6 }}>
      <Row role="button" label="Devices" detail={q.error ? 'The list could not be loaded.' : !q.data ? 'One moment.' : `${here?.device ?? 'This one'}${others ? `, and ${num(others)} more` : ' only'}.`} value={open ? 'Close' : 'See them'} accessibilityLabel="Where you are signed in. See the devices" onPress={() => setOpen(!open)} />
      {open ? (
        <View style={{ gap: 6 }}>
          {q.data?.map((x) => (
            <Text key={x.id} variant="small">
              {x.device}
              <Text variant="small" tone="muted">{`. Signed in ${onDay(x.createdAt)}${x.ipHint ? `, from ${x.ipHint}` : ''}.${x.current ? ' This one.' : ''}`}</Text>
            </Text>
          ))}
          <Text variant="small" tone="muted">
            Every sign-in is emailed to you, unless it comes from the same browser and network as a device already signed in.
          </Text>
          {others || end.isSuccess ? <Link role="button" label={end.isSuccess && !others ? 'Signed out everywhere else' : 'Sign out everywhere else'} disabled={!others} busy={end.isPending} onPress={() => end.mutate()} /> : null}
          <Wrong error={end.error} />
        </View>
      ) : null}
    </View>
  )
}

/**
 * Product updates: the signed-in login's own opt-in (never a dependent's). Off unless turned on; every change is kept
 * by the API as a consent record.
 */
function ProductUpdates() {
  const qc = useQueryClient()
  const consent = useMarketingConsent()
  const set = useMutation({
    mutationFn: (optedIn: boolean) => api.setMarketingConsent({ optedIn, source: 'settings', wordingVersion: MARKETING_CONSENT_WORDING.version }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.marketing, next)
      haptics.success()
    },
  })
  if (consent.data && !consent.data.available) return null
  const on = set.isPending ? !!set.variables : !!consent.data?.optedIn
  return (
    <Row label="Product updates" detail={MARKETING_CONSENT_WORDING.text} trailing={<Toggle value={on} disabled={consent.isPending || set.isPending} onChange={(v) => set.mutate(v)} label={on ? 'Turn off product updates' : 'Turn on product updates'} />}>
      <Disclosure field="productUpdates" />
      {consent.data?.suppressed && on ? (
        <Notice tone="warn">Mail to your sign-in address bounced or was marked as spam, so product updates are paused. Email about your account still tries to reach you.</Notice>
      ) : null}
      <Wrong error={set.error} />
    </Row>
  )
}
