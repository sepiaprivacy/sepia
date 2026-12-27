import { useState } from 'react'
import { Linking, Platform, View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { LAWS, MAX_PEOPLE } from '@sepia/core'
import { useExportData } from '../../src/account/useExportData'
import { api, queryKeys, useDashboard, useMarketingConsent, useMe } from '../../src/api'
import { mockAuth } from '../../src/api/mock'
import { setActiveProfile } from '../../src/api/profile'
import { useSession } from '../../src/auth/session'
import { ANYBODY } from '@sepia/brand'
import { boughtLine, nameOf, paymentFailed, renewalUnpaid } from '../../src/billing/offer'
import { rules } from '../../src/billing/rules'
import { sourceAt, useBilling } from '../../src/billing/useBilling'
import { useStanding } from '../../src/billing/useStanding'
import { Disclosure } from '../../src/components/Disclosure'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Loading, Notice, Row, Rows, Section, Segmented, Toggle } from '../../src/components/ui'
import { config, familiesEnabled } from '../../src/lib/config'
import { longDate, noLettersEmailWarning, signedDate } from '../../src/lib/format'
import { haptics } from '../../src/lib/haptics'
import { NATIVE } from '../../src/lib/platform'
import { disablePush, enablePush, pushAvailable, pushStatus } from '../../src/lib/push'
import { kv } from '../../src/lib/storage'
import { agentStanding, AUDIT_ONLY_NOTE, auditEmails, householdLine } from '../../src/lib/words'
import { placeFor } from '../../src/onboarding/places'
import { clearAllOnboarding } from '../../src/onboarding/state'
import { DetailsForm } from '../../src/profile/DetailsForm'
import { EmailList } from '../../src/profile/EmailList'
import { memberFirstName, useProfile } from '../../src/profile/ProfileProvider'
import { ViewingBanner } from '../../src/profile/ProfileSwitcher'
import { useTheme, type SchemePref } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'
import { DiscreetChoice, MailTrouble, NeedsOnly, PaceChoices, useChoices, useUpdatesOn } from '../../src/updates/Choices'

export default function Settings() {
  const { c, pref, setPref } = useTheme()
  const qc = useQueryClient()
  const session = useSession()
  const { household, viewing, activeId, switchTo } = useProfile()
  const viewingName = activeId && viewing ? memberFirstName(viewing) : null
  const exporter = useExportData()
  const me = useMe()
  const dash = useDashboard()
  const billing = useBilling()
  const alerts = pushAvailable()
  const [editDetails, setEditDetails] = useState(false)
  const customer = me.data?.customer
  const noLettersEmail = noLettersEmailWarning(customer, viewingName ?? undefined)
  const paused = customer?.status === 'paused' || dash.data?.agent.status === 'paused'
  const revoked = customer?.authorizationRevokedAt != null
  const stopped = customer?.stoppedByPersonAt != null
  // Before setup is done there is nothing at work: say so, and offer nothing to pause.
  const notSetUp = customer?.onboardingStep !== 'done' && !stopped && !revoked
  const standing = useStanding()
  const updatesOn = useUpdatesOn()
  const sent = (dash.data?.totals.contacted ?? 0) > 0
  const agent = agentStanding({ ...standing, setUp: !notSetUp, stopped, revoked, paused, sent }, viewingName)
  const hosted = config.mode !== 'self'
  const auditOnly = me.data?.auditOnly === true

  const toggle = useMutation({
    mutationFn: (pause: boolean) => (pause ? api.pauseAgent() : api.resumeAgent()),
    onSuccess: () => {
      haptics.success()
      void qc.invalidateQueries()
    },
  })
  const runNow = useMutation({ mutationFn: () => api.runAgent(), onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.dashboard }) })

  if (me.isPending) return <Loading />
  const law = customer?.jurisdiction ? LAWS[customer.jurisdiction] : null
  const plan = billing.status

  const whose = viewingName ? `${viewingName}'s` : 'your'
  const place = [customer?.city, law ? `${placeFor(customer?.jurisdiction, customer?.region)?.label ?? law.place} · ${law.binding ? law.short : 'no privacy law on file'}` : null].filter(Boolean).join(' · ')
  return (
    <Screen title="Settings" width="column" top={<ViewingBanner />} onRefresh={NATIVE ? () => Promise.all([me.refetch(), dash.refetch(), qc.invalidateQueries({ queryKey: queryKeys.sessions }), qc.invalidateQueries({ queryKey: ['push-status'] })]) : undefined}>
      <Section title={viewingName ? `${viewingName}'s profile` : 'You'}>
        <Rows>
          <Row label={customer?.legalName ?? 'No name yet'} detail={place || undefined} value={customer?.legalName ? 'Edit' : undefined} accessibilityLabel="Edit name or place" onPress={customer?.legalName ? () => router.push('/edit-profile') : undefined} />
          {viewingName ? (
            <Row label="Managed by you" detail={`You act for ${viewingName} and sign for them.`} last />
          ) : session.email ? (
            <Row label={session.email} detail="Your sign-in email. It is in your letters only if you list it below." last />
          ) : (
            <Row label="This computer" detail="You run Sepia yourself. There is no account and no sign-in." last />
          )}
        </Rows>
        <Disclosure field={['legalName', 'place', 'jurisdiction']} />
      </Section>

      {auditOnly ? (
        <Section title="Removal">
          <Rows>
            <Row label="Off: this is an audit" detail={AUDIT_ONLY_NOTE} last />
          </Rows>
        </Section>
      ) : (
      <>
      <Section title={viewingName ? `${viewingName}'s agent` : 'Your agent'}>
        <Rows>
          <Row
            label={agent.label}
            detail={agent.detail}
            trailing={notSetUp ? undefined : <Toggle value={!paused} disabled={toggle.isPending || revoked} onChange={(on) => toggle.mutate(!on)} label={paused ? 'Resume agent' : 'Pause agent'} />}
          >
            {toggle.error ? <Failed error={toggle.error} /> : null}
            {!notSetUp && (config.mode !== 'cloud' || config.mock) ? <Button label="Check for work now" variant="secondary" size="sm" loading={runNow.isPending} disabled={revoked} onPress={() => runNow.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
          </Row>
          {hosted ? (
            <Row
              label={customer?.authorizedAt ? `Authorization signed ${signedDate(customer.authorizedAt)}` : revoked ? `Authorization withdrawn ${longDate(customer!.authorizationRevokedAt!)}` : 'Authorization not signed yet'}
              detail={
                customer?.authorizedAt
                  ? `What lets Sepia act in ${whose} name. Read the exact text you signed, or withdraw it: that stops all new work.`
                  : stopped
                    ? 'Nothing is sent, submitted or searched. You can sign again after they allow it.'
                    : revoked
                      ? 'Nothing is sent, submitted or searched. Sign a new one to start again.'
                      : 'Nothing is sent in your name until it is signed.'
              }
              value={customer?.authorizedAt ? 'Read' : stopped ? 'History' : 'Sign'}
              onPress={() => router.push('/authorization')}
            />
          ) : null}
          <Row
            label={customer?.mailbox ?? 'No mailbox yet'}
            detail={
              customer?.mailbox
                ? `${viewingName ? 'The' : 'Your'} privacy mailbox. Letters go out from here and replies come back here, so brokers have no reason to write to your own inbox. The letters list only the email addresses below.`
                : 'The privacy mailbox is created when you set up removal.'
            }
            value={customer?.mailbox ? 'Open' : undefined}
            accessibilityLabel="Open the mailbox"
            onPress={customer?.mailbox ? () => router.push('/mailbox') : undefined}
            last
          />
        </Rows>
      </Section>

      <Section title={viewingName ? `Emails in ${viewingName}'s letters` : 'Emails in your letters'} note="A letter lists these so a broker can find the record filed under them. Listing an address also tells the broker that address. Remove one and letters sent from then on leave it out.">
        {noLettersEmail ? <Notice tone="warn">{noLettersEmail}</Notice> : null}
        <EmailList signInOffer={!viewingName} />
      </Section>
      </>
      )}

      <Section title="Details for people-search sites">
        {editDetails ? (
          <DetailsForm onDone={() => setEditDetails(false)} />
        ) : (
          <Rows>
            <Row role="button" label="Birth year, places, relatives" detail="Optional details that tell you apart from people with the same name, and the birth details a few sites won’t remove you without. Each one says who gets it." value="Edit" accessibilityLabel="Edit details" onPress={() => setEditDetails(true)} last />
          </Rows>
        )}
      </Section>

      {familiesEnabled ? (
        <Section title="People">
          <Rows>
            {household ? (
              <Row label={household.name} detail={`${householdLine(household.members)}${household.removed?.length ? ` · ${household.removed.length} removed, data still held` : ''}`} value="Manage" onPress={() => router.push('/people')} last />
            ) : (
              <Row label="Add people to your plan" detail={`One plan covers up to ${MAX_PEOPLE} people: invite other adults, and add your children or people you care for. ${ANYBODY}`} onPress={() => router.push('/people')} last />
            )}
          </Rows>
        </Section>
      ) : null}

      {hosted && !viewingName ? (
        <Section title="Plan">
          <Rows>
            <Row
              label={!plan ? 'Loading…' : plan.mode === 'beta' ? 'Free during the beta' : plan.plan === 'free' ? (plan.coveredBy === 'household' ? 'Covered by your household' : renewalUnpaid(plan) ? 'Your plan has stopped' : 'Free audit: no plan') : nameOf(plan.people)}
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
              last
            />
          </Rows>
        </Section>
      ) : null}

      {hosted && !viewingName ? (
        <Section title="Updates" note={!updatesOn ? undefined : standing.noPlan && !sent ? auditEmails : 'How often Sepia writes to you about the work. Every message is kept on the Progress page, whatever you choose.'}>
          <MailTrouble />
          {updatesOn ? <PaceChoices /> : <NeedsOnly />}
          <View style={{ borderTopWidth: 1, borderTopColor: c.line }}>
            <DiscreetChoice last />
          </View>
        </Section>
      ) : null}

      <Section title={hosted && !viewingName ? 'Alerts and news' : 'Email and alerts'}>
        <Rows>
          {hosted && !viewingName ? <ProductUpdates /> : null}
          {hosted && viewingName ? <Row label="Email" detail={`What happens for ${viewingName} is part of your own updates. Change how often on your own profile.`} last={!alerts} /> : null}
          {!hosted ? <Row label="No email from Sepia" detail="You run Sepia yourself, so it sends you nothing. What needs you appears on the dashboard, and every message is on the Progress page." last={!alerts} /> : null}
          {alerts ? <PhoneAlerts /> : null}
        </Rows>
      </Section>

      {hosted && !viewingName && session.status === 'signedIn' ? <Devices /> : null}

      <Section title="Appearance">
        <Segmented
          label="Appearance"
          value={pref}
          onChange={(p: SchemePref) => setPref(p)}
          options={[
            { id: 'system', label: 'System' },
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark' },
          ]}
        />
      </Section>

      <Section title={viewingName ? `${viewingName}'s data` : 'Your data'}>
        <Rows>
          <Row label="What we do with your information" detail="Every piece of information Sepia may ask for, what it is used for and who receives it." value="Read" onPress={() => router.push('/your-information')} />
          <Row
            label={viewingName ? `Everything Sepia holds for ${viewingName}` : 'Everything Sepia holds for you'}
            detail={`One archive with a README: ${viewingName ? 'the' : 'your sign-in and devices, the'} profile, emails, the authorization as signed, every request with its history, every letter and reply, every screenshot, the people-search results, tasks, activity and every update we wrote. Up to 3 times an hour.${hosted && !viewingName ? ' We email you each time it is downloaded.' : ''}`}
          >
            <Button label={viewingName ? `Download ${viewingName}'s data` : 'Download my data'} variant="secondary" size="sm" loading={exporter.pending} onPress={exporter.run} style={{ alignSelf: 'flex-start' }} />
            {exporter.note ? <Notice tone={exporter.note.tone}>{exporter.note.text}</Notice> : null}
          </Row>
          <Row
            label={viewingName ? `Delete ${viewingName}'s data permanently` : 'Delete my account'}
            detail={
              viewingName
                ? `Stops ${viewingName}'s agent, closes their mailbox and erases their letters, replies and screenshots. This can't be undone.`
                : "Stops your agent, closes your mailbox and erases your letters, replies, screenshots and sign-in. This can't be undone."
            }
            value="Delete"
            onPress={() => router.push(activeId && viewingName ? { pathname: '/delete-account', params: { profile: activeId } } : '/delete-account')}
            last
          />
        </Rows>
      </Section>

      <Section title="Help">
        <Rows>
          <Row label="Help and contact" detail={hosted ? 'Common questions, a person to write to, and the terms and privacy policy.' : 'Common questions, and where the guide and the code are.'} onPress={() => router.push('/help')} last />
        </Rows>
      </Section>

      <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.lg, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
        {viewingName ? <Button label="Back to my own profile" size="sm" variant="secondary" onPress={() => void switchTo(null)} /> : null}
        {session.status === 'signedIn' ? (
          <Button
            label="Sign out"
            size="sm"
            variant="secondary"
            onPress={async () => {
              await session.signOut()
              router.replace('/')
            }}
          />
        ) : null}
        {config.mock ? (
          <Button
            label="Reset demo data"
            size="sm"
            variant="ghost"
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
        <Text variant="micro" tone="muted" style={{ marginLeft: 'auto' }}>
          {/* A customer has no use for a server address. Someone running their own does. */}
          Sepia Privacy{config.mock ? ' · demo data' : hosted ? '' : ` · ${config.apiUrl}`}
        </Text>
      </View>
    </Screen>
  )
}

function Failed({ error }: { error: unknown }) {
  return (
    <Text variant="caption" tone="danger" role="alert">
      {error instanceof Error ? error.message : 'That did not work. Try again.'}
    </Text>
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
      detail={blocked ? 'Blocked in your phone’s settings. Email still reaches you.' : 'Between 9:00 and 20:00, at most one a day of each kind. An alert never shows names, brokers or listings.'}
      trailing={blocked ? undefined : <Toggle value={on} disabled={status.isPending || change.isPending} onChange={(v) => change.mutate(v)} label={on ? 'Turn off alerts on this phone' : 'Turn on alerts on this phone'} />}
      last
    >
      {blocked ? <Button label="Open phone settings" size="sm" variant="secondary" onPress={() => void Linking.openSettings()} style={{ alignSelf: 'flex-start' }} /> : null}
      {on && kinds ? (
        <View style={{ gap: space.md }}>
          <Kind label="When something needs you" text="Something in your account needs you." on={kinds.needsYou} onChange={(needsYou) => set.mutate({ push: { needsYou } })} />
          {updatesOn ? <Kind label="When there is a result" text="There is a result to see." on={kinds.results} onChange={(results) => set.mutate({ push: { results } })} /> : null}
          {now?.discreet ? (
            <Text variant="caption" tone="muted">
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
        <Text variant="callout">{label}</Text>
        <Text variant="caption" tone="muted">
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
  return (
    <Section title="Signed-in devices" note="Every sign-in is emailed to you, unless it comes from the same browser and network as a device already signed in. If you do not recognize one, sign the others out.">
      <Rows>
        {q.data?.map((x, i) => (
          <Row key={x.id} label={x.device} detail={`Signed in ${longDate(x.createdAt)}${x.ipHint ? ` · from ${x.ipHint}` : ''}`} value={x.current ? 'This one' : undefined} last={i === q.data.length - 1} />
        ))}
      </Rows>
      {q.error ? (
        <Text variant="caption" tone="muted">
          The list could not be loaded.
        </Text>
      ) : null}
      <Button label={end.isSuccess && !others ? 'Signed out everywhere else' : 'Sign out everywhere else'} size="sm" variant="secondary" disabled={!others} loading={end.isPending} onPress={() => end.mutate()} style={{ alignSelf: 'flex-start' }} />
    </Section>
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
    <Row label="Product updates" detail={MARKETING_CONSENT_WORDING.text} trailing={<Toggle value={on} disabled={consent.isPending || set.isPending} onChange={(v) => set.mutate(v)} label={on ? 'Turn off product updates' : 'Turn on product updates'} />} last={!pushAvailable()}>
      <Disclosure field="productUpdates" />
      {consent.data?.suppressed && on ? (
        <Notice tone="warn">Mail to your sign-in address bounced or was marked as spam, so product updates are paused. Email about your account still tries to reach you.</Notice>
      ) : null}
      {set.error ? <Failed error={set.error} /> : null}
    </Row>
  )
}
