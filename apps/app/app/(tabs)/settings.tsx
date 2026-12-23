import { useState, type ReactNode } from 'react'
import { Platform, Pressable, Switch, View } from 'react-native'
import { useExportData } from '../../src/account/useExportData'
import { memberFirstName, useProfile } from '../../src/profile/ProfileProvider'
import { ViewingBanner } from '../../src/profile/ProfileSwitcher'
import { setActiveProfile } from '../../src/api/profile'
import { kv } from '../../src/lib/storage'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { LAWS } from '@sepia/core'
import { api, queryKeys, useDashboard, useMarketingConsent, useMe } from '../../src/api'
import { mockAuth } from '../../src/api/mock'
import { useSession } from '../../src/auth/session'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Disclosure, InformationLink } from '../../src/components/Disclosure'
import { Button, Card, Divider, Loading, Notice } from '../../src/components/ui'
import { useBilling } from '../../src/billing/useBilling'
import { EmailList } from '../../src/profile/EmailList'
import { longDate } from '../../src/lib/format'
import { DetailsForm } from '../../src/profile/DetailsForm'
import { placeFor } from '../../src/onboarding/places'
import { clearAllOnboarding } from '../../src/onboarding/state'
import { config, familiesEnabled } from '../../src/lib/config'
import { noLettersEmailWarning } from '../../src/lib/format'
import { AUDIT_ONLY_NOTE, householdLine } from '../../src/lib/words'
import { haptics } from '../../src/lib/haptics'
import { enablePush } from '../../src/lib/push'
import { useTheme, type SchemePref } from '../../src/theme/ThemeProvider'
import { radius, space } from '../../src/theme/tokens'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
        {title}
      </Text>
      <Card style={{ gap: space.md }}>{children}</Card>
    </View>
  )
}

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
  const [pushState, setPushState] = useState<string | null>(null)
  const [editDetails, setEditDetails] = useState(false)
  const customer = me.data?.customer
  const noLettersEmail = noLettersEmailWarning(customer, viewingName ?? undefined)
  const paused = customer?.status === 'paused' || dash.data?.agent.status === 'paused'
  const revoked = customer?.authorizationRevokedAt != null
  const stopped = customer?.stoppedByPersonAt != null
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

  return (
    <Screen title="Settings" width="column" top={<ViewingBanner />}>
      <Section title={viewingName ? `${viewingName}'s profile` : 'You'}>
        <Row icon="person-outline" label={customer?.legalName ?? 'No name yet'} detail={[customer?.city, law ? `${placeFor(customer?.jurisdiction, customer?.region)?.label ?? law.place} · ${law.binding ? law.short : 'no privacy law on file'}` : null].filter(Boolean).join(' · ') || undefined} />
        {customer?.legalName ? <Button label="Edit name or place" size="sm" variant="secondary" icon="create-outline" onPress={() => router.push('/edit-profile')} style={{ alignSelf: 'flex-start' }} /> : null}
        <Disclosure field={['legalName', 'place', 'jurisdiction']} />
        {viewingName ? (
          <Row icon="shield-checkmark-outline" label="Managed by you" detail={`You act for ${viewingName} and sign for them.`} />
        ) : session.email ? (
          <Row icon="log-in-outline" label={session.email} detail="Your sign-in email. It is in your letters only if you list it below." />
        ) : (
          <Row icon="laptop-outline" label="This computer" detail="You run Sepia yourself. There is no account and no sign-in." />
        )}
      </Section>

      {familiesEnabled ? (
        <Section title="Family">
          {household ? (
            <>
              <Row icon="people-outline" label={household.name} detail={`${householdLine(household.members)}${household.removed?.length ? ` · ${household.removed.length} removed, data still held` : ''}`} />
              <Button label="Manage family" variant="secondary" size="sm" icon="arrow-forward" onPress={() => router.push('/family')} style={{ alignSelf: 'flex-start' }} />
            </>
          ) : (
            <>
              <Row icon="people-outline" label="Protect your household" detail="Sepia Family covers up to 4 people: invite the adults you live with and add your children." />
              <Button label="Create a household" variant="secondary" size="sm" icon="add" onPress={() => router.push('/family')} style={{ alignSelf: 'flex-start' }} />
            </>
          )}
        </Section>
      ) : null}

      {auditOnly ? (
        <Section title="Removal">
          <Row icon="search-outline" label="Off: this is an audit" detail={AUDIT_ONLY_NOTE} />
        </Section>
      ) : (
      <Section title={viewingName ? `${viewingName}'s agent` : 'Your agent'}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Ionicons name={paused ? 'pause-circle-outline' : 'play-circle-outline'} size={24} color={paused ? c.warn : c.group.removed} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong">{stopped ? `Stopped by ${viewingName ?? 'them'}` : revoked ? 'Stopped: authorization withdrawn' : paused ? 'Paused' : 'Working'}</Text>
            <Text variant="caption" tone="muted">
              {stopped
                ? `Nothing is sent or searched until ${viewingName ?? 'they'} allows it again, from the private link Sepia emailed them.`
                : revoked
                ? 'Nothing is sent or searched until a new authorization is signed.'
                : paused
                  ? 'No letters, replies or forms until you resume. Brokers may still answer what was sent.'
                  : 'Sends letters, reads replies and follows up.'}
            </Text>
          </View>
          <Switch
            value={!paused}
            disabled={toggle.isPending || revoked}
            onValueChange={(on) => toggle.mutate(!on)}
            accessibilityLabel={paused ? 'Resume agent' : 'Pause agent'}
            trackColor={{ true: c.accent, false: c.lineStrong }}
            thumbColor={c.bg}
            // react-native-web paints the "on" thumb teal unless told otherwise.
            {...(Platform.OS === 'web' ? ({ activeThumbColor: c.bg } as object) : {})}
          />
        </View>
        {toggle.error ? (
          <Text variant="caption" tone="danger" role="alert">
            {toggle.error instanceof Error ? toggle.error.message : 'That did not work. Try again.'}
          </Text>
        ) : null}
        {config.mode !== 'cloud' || config.mock ? <Button label="Run a turn now" variant="secondary" size="sm" icon="flash-outline" loading={runNow.isPending} disabled={revoked} onPress={() => runNow.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
      </Section>
      )}

      {hosted ? (
        <Section title="Authorization">
          <Row
            icon={revoked ? 'hand-left-outline' : 'document-lock-outline'}
            iconColor={revoked ? c.warn : undefined}
            label={customer?.authorizedAt ? `Signed ${longDate(customer.authorizedAt)}` : revoked ? `Withdrawn ${longDate(customer!.authorizationRevokedAt!)}` : 'Not signed yet'}
            detail={
              customer?.authorizedAt
                ? `What lets Sepia act in ${viewingName ? `${viewingName}'s` : 'your'} name. Read the exact text you signed, or withdraw it: that stops all new work.`
                : stopped
                  ? 'Nothing is sent, submitted or searched. You can sign again after they allow it.'
                  : revoked
                  ? 'Nothing is sent, submitted or searched. Sign a new one to start again.'
                  : 'Nothing is sent in your name until it is signed.'
            }
          />
          <Button label={customer?.authorizedAt ? 'Read or withdraw' : stopped ? 'See the history' : 'Read and sign'} size="sm" variant="secondary" icon="arrow-forward" onPress={() => router.push('/authorization')} style={{ alignSelf: 'flex-start' }} />
        </Section>
      ) : null}

      {auditOnly ? null : (
      <>
      <Section title="Privacy mailbox">
        <Row
          icon="mail-outline"
          label={customer?.mailbox ?? 'Not created yet'}
          detail={
            customer?.mailbox
              ? 'Letters go out from here and replies come back here, so brokers have no reason to write to your own inbox. The letters list only the email addresses below.'
              : 'It is created when you set up removal.'
          }
          selectable
        />
        {customer?.mailbox ? <Button label="Open the mailbox" size="sm" variant="secondary" icon="mail-open-outline" onPress={() => router.push('/mailbox')} style={{ alignSelf: 'flex-start' }} /> : null}
      </Section>

      <Section title={viewingName ? `Emails in ${viewingName}'s letters` : 'Emails in your letters'}>
        <Text variant="caption" tone="muted">
          A letter lists these so a broker can find the record filed under them. Listing an address also tells the broker that address. Remove one and letters sent from then on leave it out.
        </Text>
        {noLettersEmail ? (
          <Notice tone="warn" icon="alert-circle-outline">
            {noLettersEmail}
          </Notice>
        ) : null}
        <EmailList signInOffer={!viewingName} />
      </Section>
      </>
      )}

      <Section title="Details for people-search sites">
        {editDetails ? (
          <DetailsForm onDone={() => setEditDetails(false)} />
        ) : (
          <>
            <Row icon="id-card-outline" label="Birth year, places, relatives" detail="Optional details that tell you apart from people with the same name, and the birth details a few sites won’t remove you without. Each one says who gets it." />
            <Button label="Edit details" size="sm" variant="secondary" icon="create-outline" onPress={() => setEditDetails(true)} style={{ alignSelf: 'flex-start' }} />
          </>
        )}
      </Section>

      {hosted && !viewingName ? (
        <Section title="Plan">
          <Row
            icon="card-outline"
            label={!plan ? 'Loading…' : plan.mode === 'beta' ? 'Free during the beta' : plan.plan === 'free' ? (plan.coveredBy === 'household' ? 'Covered by your household' : 'Free audit: no plan') : plan.plan === 'family' ? 'Sepia Family' : 'Sepia Privacy'}
            detail={
              !plan
                ? undefined
                : plan.mode === 'beta'
                  ? 'Removal is on and nothing is charged.'
                  : plan.plan === 'free'
                    ? plan.removal
                      ? 'Removal is on for you.'
                      : 'Sepia searches and reports. Letters and opt-outs need a plan.'
                    : plan.status === 'billing_issue'
                      ? 'A payment failed. Open Manage plan to fix it.'
                      : plan.willRenew
                        ? `Renews ${plan.expiresAt ? longDate(plan.expiresAt) : 'automatically'}.`
                        : plan.expiresAt
                          ? `Ends ${longDate(plan.expiresAt)}. It does not renew.`
                          : 'It does not renew.'
            }
          />
          <Button label="Manage plan" size="sm" variant="secondary" icon="arrow-forward" onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />
        </Section>
      ) : null}

      <Section title="Notifications">
        {hosted && !viewingName ? <EmailNotices /> : null}
        {hosted && viewingName ? <Row icon="mail-outline" label="Email" detail={`What needs you for ${viewingName} is emailed to you, with your own. Change it on your own profile.`} /> : null}
        {!hosted ? <Row icon="mail-outline" label="No email from Sepia" detail="You run Sepia yourself, so it sends you nothing. Cards that need you appear on the dashboard." /> : null}
        {Platform.OS !== 'web' ? (
          <>
            <Divider />
            <Row icon="notifications-outline" label="Alerts on this phone" detail={pushState ?? 'A short alert when something needs you. It never shows names, brokers or listings.'} />
            <Button
              label="Turn on alerts"
              size="sm"
              variant="secondary"
              onPress={async () => {
                const r = await enablePush()
                setPushState(r === 'granted' ? 'On for this phone.' : r === 'failed' ? 'Allowed, but this phone could not be registered. Try again later; email still reaches you.' : 'Blocked. Allow notifications for Sepia in your phone’s settings.')
              }}
              style={{ alignSelf: 'flex-start' }}
            />
          </>
        ) : null}
      </Section>

      {hosted && !viewingName ? <ProductUpdates /> : null}

      {hosted && !viewingName && session.status === 'signedIn' ? <Devices /> : null}

      <Section title="Appearance">
        <View style={{ flexDirection: 'row', gap: space.sm }} role="radiogroup" accessibilityLabel="Appearance">
          {(['system', 'light', 'dark'] as SchemePref[]).map((p) => (
            <Pressable
              key={p}
              role="radio"
              aria-checked={pref === p}
              accessibilityState={{ selected: pref === p }}
              onPress={() => {
                haptics.select()
                setPref(p)
              }}
              style={{ flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: radius.md, borderWidth: pref === p ? 2 : 1, borderColor: pref === p ? c.ink : c.line, backgroundColor: pref === p ? c.brandSoft : c.surface }}
            >
              <Text variant="callout" style={{ fontWeight: '600', textTransform: 'capitalize' }}>
                {p}
              </Text>
            </Pressable>
          ))}
        </View>
      </Section>

      <Section title={viewingName ? `${viewingName}'s data` : 'Your data'}>
        <Row icon="document-text-outline" label="What we do with your information" detail="Every piece of information Sepia may ask for, what it is used for and who receives it." />
        <InformationLink label="Read it" />
        <Divider />
        <Row
          icon="download-outline"
          label={viewingName ? `Everything Sepia holds for ${viewingName}` : 'Everything Sepia holds for you'}
          detail={`One archive with a README: ${viewingName ? 'the' : 'your sign-in and devices, the'} profile, emails, the authorization as signed, every request with its history, every letter and reply, every screenshot, the people-search results, tasks and activity. Up to 3 times an hour.${hosted && !viewingName ? ' We email you each time it is downloaded.' : ''}`}
        />
        <Button
          label={viewingName ? `Download ${viewingName}'s data` : 'Download my data'}
          variant="secondary"
          size="sm"
          icon="download-outline"
          loading={exporter.pending}
          onPress={exporter.run}
          style={{ alignSelf: 'flex-start' }}
        />
        {exporter.note ? (
          <Notice tone={exporter.note.tone} icon={exporter.note.tone === 'danger' ? 'alert-circle-outline' : 'checkmark-circle-outline'}>
            {exporter.note.text}
          </Notice>
        ) : null}
        <Divider />
        <Row
          icon="trash-outline"
          iconColor={c.danger}
          label={viewingName ? `Delete ${viewingName}'s data permanently` : 'Delete my account'}
          detail={
            viewingName
              ? `Stops ${viewingName}'s agent, closes their mailbox and erases their letters, replies and screenshots. This can't be undone.`
              : "Stops your agent, closes your mailbox and erases your letters, replies, screenshots and sign-in. This can't be undone."
          }
        />
        <Button
          label={viewingName ? `Delete ${viewingName}'s data permanently` : 'Delete my account'}
          variant="danger"
          size="sm"
          icon="trash-outline"
          onPress={() => router.push(activeId && viewingName ? { pathname: '/delete-account', params: { profile: activeId } } : '/delete-account')}
          style={{ alignSelf: 'flex-start' }}
        />
      </Section>

      <Section title="Help">
        <Row icon="help-circle-outline" label="Help and contact" detail={hosted ? 'Common questions, a person to write to, and the terms and privacy policy.' : 'Common questions, and where the guide and the code are.'} />
        <Button label="Open help" size="sm" variant="secondary" icon="arrow-forward" onPress={() => router.push('/help')} style={{ alignSelf: 'flex-start' }} />
      </Section>

      <Section title="Account">
        {viewingName ? <Button label="Back to my own profile" variant="secondary" icon="person-outline" onPress={() => void switchTo(null)} /> : null}
        {session.status === 'signedIn' ? (
          <Button
            label="Sign out"
            variant="secondary"
            icon="log-out-outline"
            onPress={async () => {
              await session.signOut()
              router.replace('/')
            }}
          />
        ) : null}
        {config.mock ? (
          <Button
            label="Reset demo data"
            variant="ghost"
            icon="refresh"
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
      </Section>
      <Text variant="caption" tone="faint" center>
        {/* A customer has no use for a server address. Someone running their own does. */}
        Sepia Privacy{config.mock ? ' · demo data' : hosted ? '' : ` · ${config.apiUrl}`}
      </Text>
    </Screen>
  )
}

/** Email about your own account: what needs you, the first deletion, a weekly summary. On unless turned off. */
function EmailNotices() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const me = useMe()
  const set = useMutation({
    mutationFn: (on: boolean) => api.setNotifications(on),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      haptics.success()
    },
  })
  const on = set.isPending ? !!set.variables : (me.data?.notifications?.email ?? true)
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Ionicons name="mail-outline" size={22} color={c.muted} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">Email about your progress</Text>
          <Text variant="caption" tone="muted">
            When something needs you (at most one a day), when the first broker confirms a deletion, and a weekly summary if anything changed. Counts only, never a broker’s reply or a listing.
          </Text>
        </View>
        <Switch
          value={on}
          disabled={set.isPending}
          onValueChange={(v) => set.mutate(v)}
          accessibilityLabel={on ? 'Turn off email about your progress' : 'Turn on email about your progress'}
          trackColor={{ true: c.accent, false: c.lineStrong }}
          thumbColor={c.bg}
          {...(Platform.OS === 'web' ? ({ activeThumbColor: c.bg } as object) : {})}
        />
      </View>
      <Text variant="caption" tone="faint">
        Email about the security of your account (a new sign-in, a download of your data) is always sent.
      </Text>
      {set.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'Could not save that. Try again.'}
        </Text>
      ) : null}
    </>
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
    <Section title="Signed-in devices">
      {q.data?.map((x) => (
        <Row key={x.id} icon={/iPhone|Android|iPad|phone/i.test(x.device) ? 'phone-portrait-outline' : 'laptop-outline'} label={x.current ? `${x.device} (this one)` : x.device} detail={`Signed in ${longDate(x.createdAt)}${x.ipHint ? ` · from ${x.ipHint}` : ''}`} />
      ))}
      {q.error ? (
        <Text variant="caption" tone="muted">
          The list could not be loaded.
        </Text>
      ) : null}
      <Text variant="caption" tone="muted">
        Every sign-in is emailed to you, unless it comes from the same browser and network as a device already signed in. If you do not recognise one, sign the others out.
      </Text>
      <Button label={end.isSuccess && !others ? 'Signed out everywhere else' : 'Sign out everywhere else'} size="sm" variant="secondary" icon="log-out-outline" disabled={!others} loading={end.isPending} onPress={() => end.mutate()} style={{ alignSelf: 'flex-start' }} />
    </Section>
  )
}

/**
 * Product updates: the signed-in login's own opt-in (never a dependent's). Off unless turned on; every change is kept
 * by the API as a consent record.
 */
function ProductUpdates() {
  const { c } = useTheme()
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
    <Section title="Email from Sepia">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Ionicons name="newspaper-outline" size={22} color={c.muted} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">Product updates</Text>
          <Text variant="caption" tone="muted">
            {MARKETING_CONSENT_WORDING.text}
          </Text>
        </View>
        <Switch
          value={on}
          disabled={consent.isPending || set.isPending}
          onValueChange={(v) => set.mutate(v)}
          accessibilityLabel={on ? 'Turn off product updates' : 'Turn on product updates'}
          trackColor={{ true: c.accent, false: c.lineStrong }}
          thumbColor={c.bg}
          {...(Platform.OS === 'web' ? ({ activeThumbColor: c.bg } as object) : {})}
        />
      </View>
      <Disclosure field="productUpdates" />
      {consent.data?.suppressed && on ? (
        <Notice tone="warn" icon="alert-circle-outline">
          Mail to your sign-in address bounced or was marked as spam, so product updates are paused. Email about your account still tries to reach you.
        </Notice>
      ) : null}
      {set.error ? (
        <Notice tone="danger" icon="alert-circle-outline">
          {set.error instanceof Error ? set.error.message : 'Could not save that. Try again.'}
        </Notice>
      ) : null}
    </Section>
  )
}

function Row({ icon, iconColor, label, detail, selectable }: { icon: keyof typeof Ionicons.glyphMap; iconColor?: string; label: string; detail?: string; selectable?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
      <Ionicons name={icon} size={22} color={iconColor ?? c.muted} style={{ marginTop: 1 }} />
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong" selectable={selectable}>
          {label}
        </Text>
        {detail ? (
          <Text variant="caption" tone="muted">
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
