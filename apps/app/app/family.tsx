import { useState } from 'react'
import { View } from 'react-native'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { DependentInput, InviteInput, REMOVED_DEPENDENT_DAYS, type Household, type HouseholdMember } from '@sepia/contracts'
import { api, queryKeys, useHousehold, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Disclosure } from '../src/components/Disclosure'
import { Button, Card, Checkbox, Divider, ErrorState, Field, Loading, Notice, Segmented } from '../src/components/ui'
import { MemberIdentity, TotalsLine } from '../src/family/components'
import { Sepia } from '../src/guide/Sepia'
import { familiesEnabled } from '../src/lib/config'
import { useBilling } from '../src/billing/useBilling'
import { longDate, shortDate } from '../src/lib/format'
import { haptics } from '../src/lib/haptics'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { useLayout } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

const errorText = (e: unknown) => (e instanceof Error ? e.message : e ? 'Something went wrong. Try again.' : null)

/**
 * Sepia Family: create a household, see who's in it (other adults as totals only), invite adults, add dependents,
 * open a dependent's profile, remove people or leave. What you can do follows your role and each member's canManage.
 */
export default function Family() {
  const gate = useAuthGate()
  const params = useLocalSearchParams<{ create?: string; joined?: string; purged?: string }>()
  const q = useHousehold()
  const { wide } = useLayout()
  if (!familiesEnabled) return <Redirect href="/settings" />
  if (gate) return gate
  if (q.isPending) return <Loading label="Loading your family" />
  const h = q.data
  return (
    <Screen
      width="column"
      title={h ? h.name : 'Sepia Family'}
      subtitle={h ? `Sepia Family · ${h.members.length} of ${h.seats} ${h.seats === 1 ? 'seat' : 'seats'} used` : 'Protect up to 4 people under one plan.'}
      right={<Button label="Done" variant="secondary" size="sm" onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))} />}
      onRefresh={() => q.refetch()}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {params.purged ? <Notice icon="checkmark-circle-outline">{params.purged}'s data is permanently deleted from Sepia, and their mailbox is closed.</Notice> : null}
      {params.joined && h ? <Notice icon="checkmark-circle-outline">You've joined {h.name}. Your own letters, replies and emails stay private to you.</Notice> : null}
      {h ? <HouseholdView h={h} wide={wide} /> : !q.error ? <CreateHousehold autoFocus={!!params.create} /> : null}
    </Screen>
  )
}

function CreateHousehold({ autoFocus }: { autoFocus: boolean }) {
  const qc = useQueryClient()
  const me = useMe()
  const last = (me.data?.customer?.legalName ?? '').trim().split(/\s+/).slice(-1)[0]
  const [name, setName] = useState(last ? `The ${last} family` : '')
  const create = useMutation({
    mutationFn: () => api.createHousehold({ name: name.trim() }),
    onSuccess: (h) => {
      haptics.success()
      qc.setQueryData(queryKeys.household, h)
    },
  })
  const valid = name.trim().length >= 1 && name.trim().length <= 80
  const beta = useBilling().status?.mode !== 'live'
  return (
    <>
      <Card style={{ gap: space.lg }}>
        <View style={{ flexDirection: 'row', gap: space.lg, alignItems: 'center' }}>
          <Sepia pose="shield" size={88} />
          <View style={{ flex: 1, gap: space.xs }}>
            <Text variant="headline">One plan for your household</Text>
            <Text tone="muted" variant="callout">
              Each person gets their own agent, mailbox and letters. Adults join with their own login; children and people you care for are managed by you.
            </Text>
          </View>
        </View>
        <Field label="Household name" value={name} onChangeText={setName} placeholder="The Rivera family" autoFocus={autoFocus} maxLength={80} onSubmitEditing={() => valid && create.mutate()} error={errorText(create.error)} />
        <Button label="Create household" size="lg" disabled={!valid} loading={create.isPending} onPress={() => create.mutate()} />
        <Text variant="caption" tone="faint">
          {beta ? "Sepia Family covers up to 4 people. It is free while we're in beta." : 'Sepia Family is $149/year for up to 4 people. You choose it under Plan in Settings.'}
        </Text>
      </Card>
      <Card style={{ gap: space.sm }}>
        <Text variant="bodyStrong">What family members can see</Text>
        <Text tone="muted" variant="callout">
          The owner and admins see each adult's name and progress totals: how many companies were written to and how many requests are closed. Never letters, replies, emails or tasks.
          Other members see only who is in the household, not names. You open a dependent's full profile only if you manage them.
        </Text>
      </Card>
    </>
  )
}

function HouseholdView({ h, wide }: { h: Household; wide: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { canAdminister, meMember, activeId, switchTo } = useProfile()
  const [error, setError] = useState<string | null>(null)
  const full = h.members.length >= h.seats
  const active = h.members.filter((m) => m.status === 'active')
  const invited = h.members.filter((m) => m.status === 'invited')
  const ownProfileReady = !!meMember?.name && meMember.onboardingStep === 'done'

  const apply = (next: Household | null) => {
    qc.setQueryData(queryKeys.household, next)
    void qc.invalidateQueries({ queryKey: queryKeys.household })
  }

  const remove = useMutation({
    mutationFn: (m: HouseholdMember) => (m.status === 'invited' ? api.revokeInvite(m.profileId) : api.removeMember(m.profileId)),
    onSuccess: async (next, m) => {
      haptics.success()
      if (m.profileId === activeId) await switchTo(null)
      apply(next)
    },
    onError: (e) => setError(errorText(e)),
  })
  const restore = useMutation({
    mutationFn: (profileId: string) => api.restoreDependent(profileId),
    onSuccess: (next) => {
      haptics.success()
      apply(next)
    },
    onError: (e) => setError(errorText(e)),
  })
  const leave = useMutation({
    mutationFn: () => api.leaveHousehold(),
    onSuccess: async () => {
      await switchTo(null)
      apply(null)
    },
    onError: (e) => setError(errorText(e)),
  })

  const askRemove = async (m: HouseholdMember) => {
    setError(null)
    const who = m.status === 'invited' ? (m.inviteEmail ?? 'this person') : (m.name ?? 'this person')
    const ok =
      m.status === 'invited'
        ? await confirm({ title: 'Revoke the invite?', message: `The link sent to ${who} will stop working. You can invite them again later.`, confirmLabel: 'Revoke invite', destructive: true })
        : m.kind === 'dependent'
          ? await confirm({
              title: `Remove ${who}?`,
              message: `${who} leaves the household and their agent stops: no new letters, and mail to their Sepia mailbox is no longer stored. Their data is kept for ${REMOVED_DEPENDENT_DAYS} days, during which you can restore them or delete the data for good from this screen. After that it is deleted automatically.`,
              confirmLabel: `Remove ${memberFirstName(m)}`,
              destructive: true,
            })
          : await confirm({
              title: `Remove ${who} from the household?`,
              message: `${who} keeps their own account and data, and moves off your plan. They can still use Sepia on their own.`,
              confirmLabel: 'Remove',
              destructive: true,
            })
    if (ok) remove.mutate(m)
  }

  const askLeave = async () => {
    setError(null)
    const owner = meMember?.role === 'owner'
    const others = h.members.some((m) => !m.isMe)
    if (owner && !others && h.removed?.length) {
      await confirm({
        title: 'Someone you removed is still here',
        message: 'Their data is still held. Delete it for good or restore them first, so nobody is left with data that no one can delete.',
        confirmLabel: 'OK',
        alertOnly: true,
      })
      return
    }
    if (owner && others) {
      await confirm({
        title: "You're the owner",
        message: 'Remove the other members and revoke pending invites first, then you can leave. Transferring ownership is not available yet.',
        confirmLabel: 'OK',
        alertOnly: true,
      })
      return
    }
    const ok = await confirm({
      title: owner ? 'Close the household?' : `Leave ${h.name}?`,
      message: owner ? 'You are the only one left, so leaving closes the household. Your own profile and data stay with you.' : 'Your own profile and data stay with you. The household will no longer see your totals.',
      confirmLabel: owner ? 'Close household' : 'Leave',
      destructive: true,
    })
    if (ok) leave.mutate()
  }

  return (
    <>
      {error ? (
        <Notice tone="danger" icon="alert-circle-outline">
          {error}
        </Notice>
      ) : null}
      <View style={{ gap: space.sm }}>
        <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
          People
        </Text>
        <Card padded={false}>
          {active.map((m, i) => (
            <View key={m.profileId}>
              {i > 0 ? <Divider /> : null}
              <MemberRow m={m} canAdminister={canAdminister} ownProfileReady={ownProfileReady} onRemove={() => void askRemove(m)} busy={remove.isPending && remove.variables?.profileId === m.profileId} />
            </View>
          ))}
        </Card>
        <Text variant="caption" tone="faint">
          Other adults' letters, replies and emails are private to them. The owner and admins see their totals only.
        </Text>
      </View>

      {invited.length ? (
        <View style={{ gap: space.sm }}>
          <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
            Pending invites
          </Text>
          <Card padded={false}>
            {invited.map((m, i) => (
              <View key={m.profileId}>
                {i > 0 ? <Divider /> : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg }}>
                  <MemberIdentity m={m} />
                  {canAdminister ? <Button label="Revoke" size="sm" variant="secondary" loading={remove.isPending && remove.variables?.profileId === m.profileId} onPress={() => void askRemove(m)} /> : null}
                </View>
              </View>
            ))}
          </Card>
          <Text variant="caption" tone="faint">
            They join when they open the email, create their account and accept.
          </Text>
        </View>
      ) : null}

      {h.removed?.length ? (
        <View style={{ gap: space.sm }}>
          <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
            Removed, data still held
          </Text>
          <Card padded={false}>
            {h.removed.map((r, i) => (
              <View key={r.profileId}>
                {i > 0 ? <Divider /> : null}
                <View style={{ padding: space.lg, gap: space.md }}>
                  <View style={{ gap: 2 }}>
                    <Text variant="bodyStrong">{r.name ?? 'A dependent'}</Text>
                    <Text variant="caption" tone="muted">
                      Removed {shortDate(r.removedAt)}. Their agent is stopped. Their data is deleted automatically on {longDate(r.deleteAt)} unless you restore them or delete it sooner.
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
                    <Button label="Restore" size="sm" variant="secondary" icon="arrow-undo-outline" disabled={full} loading={restore.isPending && restore.variables === r.profileId} onPress={() => restore.mutate(r.profileId)} />
                    <Button label="Delete permanently" size="sm" variant="danger" icon="trash-outline" onPress={() => router.push({ pathname: '/delete-account', params: { profile: r.profileId } })} />
                  </View>
                  {full ? (
                    <Text variant="caption" tone="faint">
                      Every seat is taken, so they cannot be restored right now.
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
          </Card>
        </View>
      ) : null}

      {canAdminister ? (
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.lg, alignItems: 'stretch' }}>
          {/* Side by side on wide screens; stacked at natural height on phones (flex: 1 would collapse them). */}
          <View style={wide ? { flex: 1 } : undefined}>
            <InviteAdult full={full} onDone={apply} />
          </View>
          <View style={wide ? { flex: 1 } : undefined}>
            <AddDependent full={full} ownProfileReady={ownProfileReady} onDone={apply} />
          </View>
        </View>
      ) : (
        <Notice icon="information-circle-outline">Only the owner or an admin can invite people or add dependents.</Notice>
      )}

      <View style={{ gap: space.sm }}>
        <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
          Leave
        </Text>
        <Card style={{ gap: space.md }}>
          <Text tone="muted" variant="callout">
            {meMember?.role === 'owner' ? 'As the owner, you can leave once everyone else has been removed.' : 'Leaving takes you off the family plan. Your own profile and data stay with you.'}
          </Text>
          <Button label={meMember?.role === 'owner' ? 'Leave and close household' : 'Leave household'} variant="danger" size="sm" icon="exit-outline" loading={leave.isPending} onPress={() => void askLeave()} style={{ alignSelf: 'flex-start' }} />
        </Card>
      </View>
    </>
  )
}

function MemberRow({ m, canAdminister, ownProfileReady, onRemove, busy }: { m: HouseholdMember; canAdminister: boolean; ownProfileReady: boolean; onRemove: () => void; busy: boolean }) {
  const { activeId, switchTo } = useProfile()
  const viewingThis = m.isMe ? !activeId : activeId === m.profileId
  const canOpen = m.canManage && !m.isMe && m.kind === 'dependent'
  const open = async () => {
    await switchTo(m.isMe ? null : m.profileId)
    router.replace('/')
  }
  return (
    <View style={{ padding: space.lg, gap: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
        <MemberIdentity m={m} />
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {canOpen ? (
            <Button
              label={viewingThis ? 'Viewing' : m.onboardingStep === 'done' ? 'Open' : 'Set up'}
              size="sm"
              variant={viewingThis ? 'ghost' : 'secondary'}
              icon={viewingThis ? 'eye-outline' : 'arrow-forward'}
              disabled={viewingThis || (!ownProfileReady && m.onboardingStep !== 'done')}
              accessibilityHint={`Switch to ${memberFirstName(m)}'s profile`}
              onPress={() => void open()}
            />
          ) : null}
          {m.isMe && activeId ? <Button label="Switch to me" size="sm" variant="secondary" onPress={() => void open()} /> : null}
          {canAdminister && !m.isMe && m.role !== 'owner' ? <Button label="Remove" size="sm" variant="ghost" loading={busy} onPress={onRemove} accessibilityLabel={`Remove ${m.name ?? 'member'}`} /> : null}
        </View>
      </View>
      {m.totals ? <TotalsLine totals={m.totals} who={m.isMe ? 'you' : 'them'} /> : !m.isMe && m.kind === 'adult' ? <Text variant="caption" tone="faint">Progress is private.</Text> : null}
      {canOpen && m.relationship === 'managed_adult' && m.onboardingStep === 'done' ? <ShareLink m={m} /> : null}
      {canOpen && !ownProfileReady && m.onboardingStep !== 'done' ? (
        <Text variant="caption" tone="warn">
          Finish your own setup first: you sign {memberFirstName(m)}'s authorization with your own saved legal name.
        </Text>
      ) : null}
    </View>
  )
}

/**
 * An adult who is managed has no login. This mails them a private link to a page that shows what is done in their
 * name and lets them stop it. The address is used once for that email and is not kept.
 */
function ShareLink({ m }: { m: HouseholdMember }) {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const first = memberFirstName(m)
  const send = useMutation({
    mutationFn: () => api.shareView(m.profileId, email.trim()),
    onSuccess: () => {
      haptics.success()
      setSentTo(email.trim())
      setEmail('')
      setOpen(false)
    },
  })
  const valid = InviteInput.safeParse({ email: email.trim(), role: 'member' }).success
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="caption" tone="muted">
        {first} has no login. Send {first} a private link to see what Sepia does in their name, and to stop it if they want.
      </Text>
      {sentTo ? (
        <Text variant="caption" tone="brand" aria-live="polite">
          Link sent to {sentTo}. It works for 90 days.
        </Text>
      ) : null}
      {open ? (
        <>
          <Field label={`${first}'s email`} value={email} onChangeText={setEmail} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="off" autoCorrect={false} error={errorText(send.error)} help="Used once to send the link. Sepia does not keep it." />
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
            <Button label="Send the link" size="sm" icon="paper-plane-outline" disabled={!valid} loading={send.isPending} onPress={() => send.mutate()} />
            <Button label="Cancel" size="sm" variant="ghost" onPress={() => setOpen(false)} />
          </View>
        </>
      ) : (
        <Button label={sentTo ? 'Send a new link' : `Send ${first} their link`} size="sm" variant="secondary" icon="link-outline" onPress={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} />
      )}
    </View>
  )
}

function InviteAdult({ full, onDone }: { full: boolean; onDone: (h: Household) => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const invite = useMutation({
    mutationFn: () => api.invite({ email: email.trim(), role }),
    onSuccess: (h) => {
      haptics.success()
      setSentTo(email.trim())
      setEmail('')
      onDone(h)
    },
  })
  const valid = InviteInput.safeParse({ email: email.trim(), role }).success
  return (
    <Card style={{ flexGrow: 1, gap: space.md }}>
      <Text variant="headline">Invite an adult</Text>
      <Text tone="muted" variant="callout">
        They get an email, create their own account and sign their own authorization. You'll see their totals only.
      </Text>
      <Field label="Their email" value={email} onChangeText={setEmail} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="off" autoCorrect={false} error={errorText(invite.error)} />
      <Disclosure field="inviteEmail" />
      <View style={{ gap: 6 }}>
        <Text variant="caption" tone="muted" style={{ fontWeight: '600' }}>
          Role
        </Text>
        <Segmented
          label="Role"
          value={role}
          onChange={setRole}
          options={[
            { id: 'member', label: 'Member' },
            { id: 'admin', label: 'Admin' },
          ]}
        />
        <Text variant="caption" tone="faint">
          {role === 'admin' ? 'Admins can invite people and manage dependents.' : 'Members have their own protection and can leave at any time.'}
        </Text>
      </View>
      {sentTo ? (
        <Text variant="caption" tone="brand" aria-live="polite">
          Invite sent to {sentTo}.
        </Text>
      ) : null}
      <Button label={full ? 'All seats are taken' : 'Send invite'} icon="paper-plane-outline" disabled={!valid || full} loading={invite.isPending} onPress={() => invite.mutate()} />
    </Card>
  )
}

function AddDependent({ full, ownProfileReady, onDone }: { full: boolean; ownProfileReady: boolean; onDone: (h: Household) => void }) {
  const [legalName, setLegalName] = useState('')
  const [relationship, setRelationship] = useState<'child' | 'managed_adult'>('child')
  const [attest, setAttest] = useState(false)
  const add = useMutation({
    // The statement goes along exactly as shown below, so what is stored is what was agreed to.
    mutationFn: () => api.addDependent({ legalName: legalName.trim().replace(/\s+/g, ' '), relationship, attest: true, statement }),
    onSuccess: (h) => {
      haptics.success()
      setLegalName('')
      setAttest(false)
      onDone(h)
    },
  })
  const words = legalName.trim().split(/\s+/).filter(Boolean)
  const valid = attest && words.length >= 2 && DependentInput.safeParse({ legalName: legalName.trim(), relationship, attest: true }).success
  const first = words[0] ?? 'this person'
  const statement =
    (relationship === 'child'
      ? `I am ${first}'s parent or legal guardian, and I have the legal right to ask companies to delete ${first}'s personal information on their behalf.`
      : `I am legally authorized to act for ${first} (for example under a power of attorney or guardianship), or ${first} has asked me in writing to manage this for them.`) +
    ` I understand Sepia will act in ${first}'s name based on this statement, and that making it falsely may be unlawful.`
  return (
    <Card style={{ flexGrow: 1, gap: space.md }}>
      <Text variant="headline">Add a dependent</Text>
      <Text tone="muted" variant="callout">
        A child, or an adult you care for who doesn't have their own login. You manage their profile and sign for them.
      </Text>
      {!ownProfileReady ? <Notice tone="warn" icon="alert-circle-outline">Finish setting up your own profile first. You sign a dependent's authorization with your own saved legal name.</Notice> : null}
      <Field label="Their full legal name" value={legalName} onChangeText={setLegalName} placeholder="e.g. Maya Grace Rivera" autoCapitalize="words" autoCorrect={false} autoComplete="off" maxLength={120} error={errorText(add.error)} />
      <Disclosure field="legalName" />
      <View style={{ gap: 6 }}>
        <Text variant="caption" tone="muted" style={{ fontWeight: '600' }}>
          Relationship
        </Text>
        <Segmented
          label="Relationship"
          value={relationship}
          onChange={setRelationship}
          options={[
            { id: 'child', label: 'My child' },
            { id: 'managed_adult', label: 'An adult I care for' },
          ]}
        />
      </View>
      <Checkbox checked={attest} onChange={setAttest} label="Legal confirmation">
        <Text variant="callout">{statement}</Text>
      </Checkbox>
      <Button label={full ? 'All seats are taken' : 'Add dependent'} icon="person-add-outline" disabled={!valid || full || !ownProfileReady} loading={add.isPending} onPress={() => add.mutate()} />
    </Card>
  )
}
