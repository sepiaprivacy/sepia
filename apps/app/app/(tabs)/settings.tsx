import { useState, type ReactNode } from 'react'
import { Platform, Pressable, Switch, View } from 'react-native'
import { useExportData } from '../../src/account/useExportData'
import { memberFirstName, useProfile } from '../../src/profile/ProfileProvider'
import { ViewingBanner } from '../../src/profile/ProfileSwitcher'
import { setActiveProfile } from '../../src/api/profile'
import { kv } from '../../src/lib/storage'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput, MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { LAWS } from '@sepia/core'
import { api, queryKeys, useDashboard, useMarketingConsent, useMe } from '../../src/api'
import { mockAuth } from '../../src/api/mock'
import { useSession } from '../../src/auth/session'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Disclosure, InformationLink } from '../../src/components/Disclosure'
import { Button, Card, Divider, Field, Loading, Notice } from '../../src/components/ui'
import { DetailsForm } from '../../src/profile/DetailsForm'
import { clearOnboarding } from '../../src/onboarding/state'
import { config, familiesEnabled } from '../../src/lib/config'
import { noLettersEmailWarning } from '../../src/lib/format'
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
  const [newEmail, setNewEmail] = useState('')
  const [pushState, setPushState] = useState<string | null>(null)
  const [editDetails, setEditDetails] = useState(false)
  const customer = me.data?.customer
  const noLettersEmail = noLettersEmailWarning(customer, viewingName ?? undefined)
  const paused = customer?.status === 'paused' || dash.data?.agent.status === 'paused'

  const toggle = useMutation({
    mutationFn: (pause: boolean) => (pause ? api.pauseAgent() : api.resumeAgent()),
    onSuccess: () => {
      haptics.success()
      void qc.invalidateQueries()
    },
  })
  const runNow = useMutation({ mutationFn: () => api.runAgent(), onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.dashboard }) })
  const emailLetters = useMutation({
    mutationFn: (v: { address: string; letters: boolean }) => api.setEmailLetters(v.address, v.letters),
    onSuccess: (next) => qc.setQueryData(queryKeys.me, next),
  })
  const addEmail = useMutation({
    mutationFn: (a: string) => api.addEmail(a),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      setNewEmail('')
      haptics.success()
    },
  })

  if (me.isPending) return <Loading />
  const law = customer?.jurisdiction ? LAWS[customer.jurisdiction] : null
  const emailOk = AddEmailInput.safeParse({ address: newEmail.trim() }).success

  return (
    <Screen title="Settings" width="column" top={<ViewingBanner />}>
      <Section title={viewingName ? `${viewingName}'s profile` : 'You'}>
        <Row icon="person-outline" label={customer?.legalName ?? '—'} detail={[customer?.city, law ? `${law.place} · ${law.short === 'request' ? 'no state privacy law' : law.short}` : null].filter(Boolean).join(' · ') || undefined} />
        <Disclosure field={['legalName', 'place', 'jurisdiction']} />
        {viewingName ? (
          <Row icon="shield-checkmark-outline" label={`Managed by you`} detail={`You signed ${viewingName}'s authorization as their guardian.`} />
        ) : session.email ? (
          <Row icon="log-in-outline" label={session.email} detail="Your sign-in email" />
        ) : (
          <Row icon="laptop-outline" label="This computer" detail={`Running in ${config.mode} mode`} />
        )}
      </Section>

      {familiesEnabled ? (
        <Section title="Family">
          {household ? (
            <>
              <Row icon="people-outline" label={household.name} detail={`Sepia Family · ${household.members.filter((m) => m.status === 'active').length} protected${household.members.some((m) => m.status === 'invited') ? ` · ${household.members.filter((m) => m.status === 'invited').length} invited` : ''}`} />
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

      <Section title={viewingName ? `${viewingName}'s agent` : 'Your agent'}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Ionicons name={paused ? 'pause-circle-outline' : 'play-circle-outline'} size={24} color={paused ? c.warn : c.group.removed} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong">{paused ? 'Paused' : 'Working for you'}</Text>
            <Text variant="caption" tone="muted">
              {paused ? 'No letters, replies or forms until you resume. Legal clocks keep running.' : 'Sends letters, answers replies and chases deadlines.'}
            </Text>
          </View>
          <Switch
            value={!paused}
            disabled={toggle.isPending}
            onValueChange={(on) => toggle.mutate(!on)}
            accessibilityLabel={paused ? 'Resume agent' : 'Pause agent'}
            trackColor={{ true: c.accent, false: c.lineStrong }}
            thumbColor={c.bg}
            // react-native-web paints the "on" thumb teal unless told otherwise.
            {...(Platform.OS === 'web' ? ({ activeThumbColor: c.bg } as object) : {})}
          />
        </View>
        {config.mode !== 'cloud' || config.mock ? <Button label="Run a turn now" variant="secondary" size="sm" icon="flash-outline" loading={runNow.isPending} onPress={() => runNow.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
      </Section>

      <Section title="Privacy mailbox">
        <Row icon="mail-outline" label={customer?.mailbox ?? 'Not created yet'} detail="Letters go out from here and replies come back here. Brokers never see your real inbox." selectable />
      </Section>

      <Section title="Emails brokers may know">
        {noLettersEmail ? (
          <Notice tone="warn" icon="alert-circle-outline">
            {noLettersEmail}
          </Notice>
        ) : null}
        {customer?.knownEmails.map((e) => (
          <View key={e.address} style={{ gap: space.xs }}>
            <Row
              icon={e.verifiedAt ? 'checkmark-circle' : 'time-outline'}
              iconColor={e.verifiedAt ? c.group.removed : c.warn}
              label={e.address}
              detail={`${e.verifiedAt ? 'Confirmed' : 'Waiting for you to click the confirmation link'} · ${e.letters === false ? 'not in letters, so no broker is told it' : 'listed in letters to brokers'}`}
            />
            <Button
              size="sm"
              variant="ghost"
              label={e.letters === false ? 'Put in letters' : 'Leave out of letters'}
              loading={emailLetters.isPending && emailLetters.variables?.address === e.address}
              onPress={() => emailLetters.mutate({ address: e.address, letters: e.letters === false })}
              style={{ alignSelf: 'flex-start' }}
            />
          </View>
        ))}
        <Divider />
        <Field label="Add an email" value={newEmail} onChangeText={setNewEmail} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="email" autoCorrect={false} error={addEmail.error instanceof Error ? addEmail.error.message : null} />
        <Disclosure field="emails" />
        <Button label="Add and send confirmation" size="sm" variant="secondary" icon="add" disabled={!emailOk} loading={addEmail.isPending} onPress={() => addEmail.mutate(newEmail.trim())} style={{ alignSelf: 'flex-start' }} />
      </Section>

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

      <Section title="Notifications">
        <Row icon="notifications-outline" label={Platform.OS === 'web' ? 'Email alerts' : 'Push notifications'} detail={Platform.OS === 'web' ? 'In the browser we email you when something needs you.' : pushState ?? 'When a broker confirms deletion, or your agent needs you.'} />
        {Platform.OS !== 'web' ? (
          <Button
            label="Turn on notifications"
            size="sm"
            variant="secondary"
            onPress={async () => setPushState((await enablePush()) === 'granted' ? 'On' : 'Blocked — allow them in system Settings')}
            style={{ alignSelf: 'flex-start' }}
          />
        ) : null}
      </Section>

      {config.mode !== 'self' && !viewingName ? <ProductUpdates /> : null}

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
        <Row icon="document-text-outline" label="What we do with your information" detail="Every piece of information Sepia may ask for, what it is used for and exactly who receives it." />
        <InformationLink label="Read it" />
        <Divider />
        <Row
          icon="download-outline"
          label={viewingName ? `Everything Sepia holds for ${viewingName}` : 'Everything Sepia holds for you'}
          detail="One archive: profile, emails, authorization, every request and its history, every letter and reply (as .eml), form runs with screenshots, tasks and activity, plus a README that explains it. Up to 3 times an hour."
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
              await clearOnboarding()
              if (activeId) await clearOnboarding(activeId)
              await setActiveProfile(null)
              await kv.remove('sepia.hasAccount')
              qc.clear()
              router.replace('/')
            }}
          />
        ) : null}
      </Section>
      <Text variant="caption" tone="faint" center>
        Sepia · {config.mock ? 'demo data' : config.apiUrl}
      </Text>
    </Screen>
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
