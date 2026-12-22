import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { HouseholdMember } from '@sepia/contracts'
import { useExportData } from '../src/account/useExportData'
import { api, ApiError, queryKeys, useMe } from '../src/api'
import { SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { clearOnboarding } from '../src/onboarding/state'
import { useAuthGate } from '../src/auth/guard'
import { useSession } from '../src/auth/session'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Button, Card, Checkbox, Field, Notice } from '../src/components/ui'
import { config, familiesEnabled } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/**
 * The one place an account (or a dependent's data) is deleted. Serious on purpose: it says what goes, what stays and
 * what it means for the household, offers the export first, and needs DELETE typed before the button works.
 *
 * - /delete-account: your own account (DELETE /api/account; never the active profile).
 * - /delete-account?profile=<id>: a dependent you manage (DELETE /api/household/members/:id?purge=1).
 */
export default function DeleteAccount() {
  const gate = useAuthGate()
  const { profile } = useLocalSearchParams<{ profile?: string }>()
  const { household } = useProfile()
  if (gate) return gate
  if (profile) {
    // Someone you manage, or someone you removed earlier whose data is still held: both can be deleted for good.
    const removed = household?.removed?.find((r) => r.profileId === profile)
    const dependent: HouseholdMember | null =
      household?.members.find((m) => m.profileId === profile && m.kind === 'dependent' && m.canManage && !m.isMe) ??
      (removed ? { profileId: removed.profileId, name: removed.name, role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, isMe: false, canManage: false, onboardingStep: null, totals: null } : null)
    if (!dependent) {
      return (
        <Screen width="column" title="Delete data">
          <Notice tone="warn">Only a household owner or admin can delete a dependent's data, and only for someone in their household.</Notice>
          <Button label="Back" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />
        </Screen>
      )
    }
    return <DeleteDependent m={dependent} />
  }
  return <DeleteOwnAccount />
}

function DeleteOwnAccount() {
  const session = useSession()
  const { household, meMember } = useProfile()
  const exporter = useExportData()
  const [typed, setTyped] = useState('')
  const [withDependents, setWithDependents] = useState(false)
  /** The server knows best: a 409 tells us about household rules the cached view may have missed. */
  const [serverBlock, setServerBlock] = useState<{ code: string; message: string } | null>(null)

  const b = useBilling()
  const [knowsPlanStays, setKnowsPlanStays] = useState(false)
  const others = household?.members.filter((m) => !m.isMe) ?? []
  const owner = meMember?.role === 'owner'
  const adultsOrInvites = others.filter((m) => m.kind !== 'dependent')
  // People removed from the household earlier still have data here: they are deleted with the owner too.
  const dependents = [...others.filter((m) => m.kind === 'dependent').map((m) => ({ profileId: m.profileId, name: m.name })), ...(owner ? (household?.removed ?? []).map((r) => ({ profileId: r.profileId, name: r.name })) : [])]
  // A plan that renews is not cancelled by deleting the account: say so, with the way to cancel it.
  const plan = b.status
  const renews = config.mode !== 'self' && !!plan && plan.mode === 'live' && plan.plan !== 'free' && plan.willRenew && plan.source !== 'promotional'
  const mustRemoveOthers = (owner && adultsOrInvites.length > 0) || serverBlock?.code === 'owner_must_transfer_or_remove'
  const needsDependentConsent = (owner && dependents.length > 0) || serverBlock?.code === 'dependents_need_confirmation'

  const del = useMutation({
    mutationFn: () => api.deleteAccount({ confirm: 'DELETE', ...(needsDependentConsent && withDependents ? { deleteDependents: true } : {}), ...(knowsPlanStays ? { subscriptionAcknowledged: true } : {}) }),
    onSuccess: async (res) => {
      haptics.success()
      // Leave the signed-in area first so the auth gate never flashes /sign-in, then forget everything locally.
      router.replace({ pathname: '/goodbye', params: { days: String(res.backupRetentionDays), profiles: String(res.profiles) } })
      // Setup answers kept on this device, for you and anyone deleted with you, go with the rest.
      await session.forgetLocally()
    },
    onError: (e) => {
      if (e instanceof ApiError && (e.code === 'owner_must_transfer_or_remove' || e.code === 'dependents_need_confirmation' || e.code === 'subscription_active')) setServerBlock({ code: e.code, message: e.message })
    },
  })

  const planBlocks = renews || serverBlock?.code === 'subscription_active'
  const ready = typed.trim() === 'DELETE' && !mustRemoveOthers && (!needsDependentConsent || withDependents) && (!planBlocks || knowsPlanStays)
  const genericError = del.error && !(del.error instanceof ApiError && (del.error.code === 'owner_must_transfer_or_remove' || del.error.code === 'dependents_need_confirmation' || del.error.code === 'subscription_active')) ? del.error : null

  return (
    <Screen width="column" title="Delete your account" subtitle="Permanent. Read this first." right={<Button label="Cancel" variant="secondary" size="sm" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />}>
      <Notice tone="danger" icon="warning-outline">
        Deleting your account can't be undone. We can't restore anything afterwards, and your agent stops for good.
      </Notice>

      <WhatGoes who="you" />
      <WhatStays />

      {planBlocks ? (
        <Block title="Your subscription">
          <Notice tone="warn" icon="card-outline" action={<Button label="Manage subscription" variant="secondary" size="sm" icon="open-outline" onPress={() => void b.manage()} style={{ alignSelf: 'flex-start' }} />}>
            {plan && plan.plan !== 'free'
              ? `Your ${plan.plan === 'family' ? 'Sepia Family' : 'Sepia Privacy'} plan${plan.expiresAt ? ` renews on ${new Date(plan.expiresAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}` : ' is set to renew'}, billed through ${SOURCE_NAME[plan.source ?? 'other']}. `
              : 'Your plan is set to renew. '}
            Deleting your account does not cancel it, and you will keep being charged. Cancel it there first.
          </Notice>
          <Checkbox checked={knowsPlanStays} onChange={setKnowsPlanStays} label="I understand my subscription is not cancelled by deleting my account">
            <Text>I have cancelled it, or I understand that it keeps renewing until I cancel it where I bought it.</Text>
          </Checkbox>
        </Block>
      ) : null}

      {familiesEnabled && household && meMember ? (
        <Block title="Your household">
          {mustRemoveOthers ? (
            <Notice tone="warn" icon="people-outline" action={<Button label="Manage family" variant="secondary" size="sm" icon="arrow-forward" onPress={() => router.push('/family')} style={{ alignSelf: 'flex-start' }} />}>
              {serverBlock?.code === 'owner_must_transfer_or_remove'
                ? serverBlock.message
                : `You own ${household.name}, and other adults${adultsOrInvites.some((m) => m.status === 'invited') ? ' or pending invites' : ''} are in it. Remove them (they keep their own accounts and data) or revoke the invites first. Transferring ownership isn't available yet.`}
            </Notice>
          ) : needsDependentConsent ? (
            <>
              <Text>
                You own {household.name}. The people you manage there have no login of their own, so deleting your account deletes their data too:
              </Text>
              {dependents.map((m) => (
                <Bullet key={m.profileId} icon="person-remove-outline">
                  {m.name ?? 'A dependent'}: profile, mailbox, letters, replies, screenshots and history
                </Bullet>
              ))}
              {serverBlock?.code === 'dependents_need_confirmation' ? <Notice tone="warn">{serverBlock.message}</Notice> : null}
              <Checkbox checked={withDependents} onChange={setWithDependents} label="Also delete the data of everyone I manage">
                <Text>
                  Also permanently delete the data of {dependents.length ? dependents.map((m) => (m.name ?? '').trim().split(/\s+/)[0] || 'them').join(' and ') : 'everyone I manage'}. The household closes.
                </Text>
              </Checkbox>
            </>
          ) : owner ? (
            <Text tone="muted">You're the only one in {household.name}, so it closes with your account.</Text>
          ) : (
            <Text tone="muted">You'll be removed from {household.name} first. The rest of the household and their data are not affected.</Text>
          )}
        </Block>
      ) : null}

      <Block title="Want a copy first?">
        <Text tone="muted">Download everything we hold for you (a ZIP with a README) before it's gone.</Text>
        <Button label="Download my data first" variant="secondary" size="sm" icon="download-outline" loading={exporter.pending} onPress={exporter.run} style={{ alignSelf: 'flex-start' }} />
        {exporter.note ? <Notice tone={exporter.note.tone}>{exporter.note.text}</Notice> : null}
      </Block>

      <Confirmation typed={typed} setTyped={setTyped} disabledReason={mustRemoveOthers ? 'Sort out your household first.' : null} />

      {genericError ? <Notice tone="danger" icon="alert-circle-outline">{genericError instanceof Error ? genericError.message : 'Deleting failed. Nothing was deleted. Try again.'}</Notice> : null}

      <Button
        label={config.mode === 'self' ? 'Delete everything on this computer' : 'Delete my account permanently'}
        variant="danger"
        icon="trash-outline"
        disabled={!ready}
        loading={del.isPending}
        onPress={() => del.mutate()}
        hint="Deletes your account and data. This cannot be undone."
      />
    </Screen>
  )
}

function DeleteDependent({ m }: { m: HouseholdMember }) {
  const qc = useQueryClient()
  const me = useMe()
  const { switchTo, activeId } = useProfile()
  const first = memberFirstName(m, 'this person')
  const full = m.name ?? first
  const [typed, setTyped] = useState('')
  // The export acts on the active profile: only offer it while viewing this dependent.
  const viewingThem = activeId === m.profileId
  const exporter = useExportData()

  const purge = useMutation({
    mutationFn: () => api.purgeDependent(m.profileId),
    onSuccess: async (next) => {
      haptics.success()
      await switchTo(null)
      await clearOnboarding(me.data?.user?.id ?? 'local', m.profileId)
      qc.setQueryData(queryKeys.household, next)
      void qc.invalidateQueries({ queryKey: queryKeys.household })
      router.replace({ pathname: '/family', params: { purged: first } })
    },
  })

  return (
    <Screen width="column" title={`Delete ${first}'s data`} subtitle="Permanent. Read this first." right={<Button label="Cancel" variant="secondary" size="sm" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />}>
      <Notice tone="danger" icon="warning-outline">
        This permanently deletes everything Sepia holds for {full}. It can't be undone, and {first}'s agent stops for good.
      </Notice>
      <WhatGoes who={first} dependent />
      <WhatStays />
      <Block title="Your household">
        <Text tone="muted">{first} leaves the household and their seat frees up. Nothing about you or other members changes.</Text>
      </Block>
      {viewingThem ? (
        <Block title="Want a copy first?">
          <Text tone="muted">Download everything we hold for {first} (a ZIP with a README) before it's gone.</Text>
          <Button label={`Download ${first}'s data first`} variant="secondary" size="sm" icon="download-outline" loading={exporter.pending} onPress={exporter.run} style={{ alignSelf: 'flex-start' }} />
          {exporter.note ? <Notice tone={exporter.note.tone}>{exporter.note.text}</Notice> : null}
        </Block>
      ) : null}
      <Confirmation typed={typed} setTyped={setTyped} disabledReason={null} />
      {purge.error ? <Notice tone="danger" icon="alert-circle-outline">{purge.error instanceof Error ? purge.error.message : 'Deleting failed. Try again.'}</Notice> : null}
      <Button label={`Delete ${first}'s data permanently`} variant="danger" icon="trash-outline" disabled={typed.trim() !== 'DELETE'} loading={purge.isPending} onPress={() => purge.mutate()} />
    </Screen>
  )
}

function WhatGoes({ who, dependent }: { who: string; dependent?: boolean }) {
  const your = who === 'you' ? 'your' : `${who}'s`
  return (
    <Block title="What gets deleted">
      <Bullet icon="person-outline">{who === 'you' ? 'Your' : `${who}'s`} profile: legal name, location, phone and every known email address</Bullet>
      <Bullet icon="document-text-outline">The signed authorization</Bullet>
      <Bullet icon="mail-outline">The privacy mailbox closes. Mail sent to it afterwards is dropped unread, and the address is never given to anyone else</Bullet>
      <Bullet icon="albums-outline">Every request with its history, every letter and broker reply, form runs and their screenshots, tasks and the activity feed</Bullet>
      <Bullet icon="pause-circle-outline">
        {dependent ? `${who}'s` : 'Your'} agent stops and no new work starts. A web form or search that is running at this very moment may still finish; anything it writes is erased within about two hours
      </Bullet>
      {!dependent && config.mode !== 'self' ? <Bullet icon="phone-portrait-outline">Your sign-in, and every session on every device; notifications stop</Bullet> : null}
      <Text variant="caption" tone="faint">
        Stored files ({your} raw mail and screenshots) are erased with the rest, not just hidden.
      </Text>
    </Block>
  )
}

function WhatStays() {
  return (
    <Block title="What deletion can't reach">
      <Bullet icon="paper-plane-outline">Requests already sent can't be unsent. Brokers keep their own record of the request, and data they already deleted stays deleted</Bullet>
      <Bullet icon="cloud-outline">Encrypted database backups expire on their own within 30 days; until then they are never restored for one person</Bullet>
      <Bullet icon="stats-chart-outline">An anonymous note that an account was deleted (when, and how many records), with nothing that identifies you</Bullet>
      {config.mode === 'self' ? null : <Bullet icon="card-outline">A subscription bought in the App Store, Google Play or on the web. Deleting your account does not cancel it: cancel it where you bought it</Bullet>}
    </Block>
  )
}

function Confirmation({ typed, setTyped, disabledReason }: { typed: string; setTyped: (v: string) => void; disabledReason: string | null }) {
  return (
    <Block title="Confirm">
      <Field
        label="Type DELETE to confirm"
        value={typed}
        onChangeText={setTyped}
        placeholder="DELETE"
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        help={disabledReason ?? 'In capital letters.'}
      />
    </Block>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
        {title}
      </Text>
      <Card style={{ gap: space.md }}>{children}</Card>
    </View>
  )
}

function Bullet({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: ReactNode }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
      <Ionicons name={icon} size={20} color={c.muted} style={{ marginTop: 2 }} />
      <Text style={{ flex: 1 }}>{children}</Text>
    </View>
  )
}
