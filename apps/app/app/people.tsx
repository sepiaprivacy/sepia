import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ADDED_PRICE, PRICE_LINE } from '@sepia/brand'
import { MAX_PEOPLE } from '@sepia/core'
import { ATTESTATION_TEXT, ATTESTATION_VERSION, DependentInput, InviteInput, REMOVED_DEPENDENT_DAYS, type Household, type HouseholdMember } from '@sepia/contracts'
import { api, queryKeys, useHousehold, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Disclosure } from '../src/components/Disclosure'
import { Actions, Button, Checkbox, ErrorState, Field, Loading, Notice, Row, Rows, Section, Segmented } from '../src/components/ui'
import { MemberIdentity, TotalsLine } from '../src/family/components'
import { Sepia } from '../src/guide/Sepia'
import { familiesEnabled } from '../src/lib/config'
import { changedElsewhere, MOST_PEOPLE } from '../src/billing/offer'
import { rules } from '../src/billing/rules'
import { sourceHere, useBilling } from '../src/billing/useBilling'
import { longDate, shortDate } from '../src/lib/format'
import { haptics } from '../src/lib/haptics'
import { NATIVE } from '../src/lib/platform'
import { NOT_FOR_SALE } from '../src/lib/words'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

const errorText = (e: unknown) => (e instanceof Error ? e.message : e ? 'Something went wrong. Try again.' : null)

/**
 * The people on your plan: create a household, see who's in it (other adults as totals only), invite adults, add dependents,
 * open a dependent's profile, remove people or leave. What you can do follows your role and each member's canManage.
 */
export default function People() {
  const gate = useAuthGate()
  const params = useLocalSearchParams<{ create?: string; joined?: string; purged?: string }>()
  const q = useHousehold()
  if (!familiesEnabled) return <Redirect href="/settings" />
  if (gate) return gate
  if (q.isPending) return <Loading label="Loading the people on your plan" />
  const h = q.data
  return (
    <Screen
      width="column"
      topInset={false}
      title={h ? h.name : 'People on your plan'}
      subtitle={h ? placesLine(h) : `One plan covers up to ${MAX_PEOPLE} people.`}
      onRefresh={() => q.refetch()}
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {params.purged ? <Notice>{params.purged}'s data is permanently deleted from Sepia, and their mailbox is closed.</Notice> : null}
      {params.joined && h ? <Notice>You've joined {h.name}. Your own letters, replies and emails stay private to you.</Notice> : null}
      {h ? <HouseholdView h={h} /> : !q.error ? <CreateHousehold autoFocus={!!params.create} /> : null}
    </Screen>
  )
}

/** How many places the plan has and how many are taken. Without a plan there are none to count. */
function placesLine(h: Household): string {
  const people = `${h.members.length} ${h.members.length === 1 ? 'person' : 'people'}`
  if (h.plan === 'free') return `${people}. No plan covers them right now.`
  if (h.members.length > h.seats) return `${people}, and the plan covers ${h.seats}.`
  return `The plan covers ${h.seats} ${h.seats === 1 ? 'person' : 'people'}. ${h.members.length} ${h.members.length === 1 ? 'place is' : 'places are'} taken.`
}

/** To the plan page, with this many people already chosen. */
const toPlan = (people: number) => router.push({ pathname: '/plan', params: { people: String(Math.min(people, MAX_PEOPLE)) } })

function CreateHousehold({ autoFocus }: { autoFocus: boolean }) {
  const qc = useQueryClient()
  const me = useMe()
  const last = (me.data?.customer?.legalName ?? '').trim().split(/\s+/).slice(-1)[0]
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  // Your name may arrive after the screen does (a reload, a link): the suggestion waits for it, and never overwrites.
  useEffect(() => {
    if (last && !touched) setName(`The ${last} household`)
  }, [last, touched])
  const create = useMutation({
    mutationFn: () => api.createHousehold({ name: name.trim() }),
    onSuccess: (h) => {
      haptics.success()
      qc.setQueryData(queryKeys.household, h)
    },
  })
  const valid = name.trim().length >= 1 && name.trim().length <= 80
  const b = useBilling()
  const beta = b.status?.mode !== 'live'
  // One plan, one person: a household would have no place for anybody. People are added to the plan first.
  const needsPlaces = !beta && (b.status?.people ?? 0) < 2
  return (
    <>
      <Section title="One plan, several people">
        <View style={{ flexDirection: 'row', gap: space.lg, alignItems: 'flex-start' }}>
          <Text tone="muted" style={{ flex: 1 }}>
            Each person gets their own agent, mailbox and letters. Adults join with their own login; children and people you care for are managed by you.
          </Text>
          <Sepia pose="shield" size={80} />
        </View>
        {needsPlaces ? (
          <>
            <Text tone="muted">
              {b.byCode
                ? `Your plan has to cover more than one person first. ${NOT_FOR_SALE} Some codes are for several people.`
                : b.shut
                  ? 'Your plan has to cover more than one person first, and plans are not in this app yet.'
                  : b.status?.people
                    ? changedElsewhere(b.status, sourceHere()) ? `Your plan covers you. ${changedElsewhere(b.status, sourceHere())}` : `Your plan covers you. Add people to it first${rules.publishedPrices ? `: ${ADDED_PRICE.replace('/year', ' a year')} for each` : ''}, up to ${MAX_PEOPLE} in total.`
                    : `Choose a plan first, for you and the people you add${rules.publishedPrices ? `. ${PRICE_LINE}` : `, up to ${MAX_PEOPLE} in total.`}`}
            </Text>
            {b.shut || (b.status?.people && changedElsewhere(b.status, sourceHere())) ? null : <Button label={b.byCode ? 'Use a code' : b.status?.people ? 'Add a person to the plan' : 'Choose a plan'} onPress={() => toPlan(2)} style={{ alignSelf: 'flex-start' }} />}
          </>
        ) : (
          <>
            <Field label="Household name" value={name} onChangeText={(v) => (setTouched(true), setName(v))} placeholder="The Rivera household" autoFocus={autoFocus} maxLength={80} onSubmitEditing={() => valid && create.mutate()} error={errorText(create.error)} />
            <Button label="Create household" disabled={!valid} loading={create.isPending} onPress={() => create.mutate()} style={{ alignSelf: 'flex-start' }} />
            <Text variant="caption" tone="muted">
              {beta ? `One plan covers up to ${MAX_PEOPLE} people. It is free while we're in beta.` : `Your plan covers ${b.status!.people} people, you included.`}
            </Text>
          </>
        )}
      </Section>
      <Section title="What the others can see">
        <Text tone="muted" variant="callout">
          The owner and admins see each adult's name and progress totals: how many companies were written to and how many requests are closed. Never letters, replies, emails or tasks.
        </Text>
        <Text tone="muted" variant="callout">
          Other members see only who is in the household, not names. You open a dependent's full profile only if you manage them.
        </Text>
      </Section>
    </>
  )
}

function HouseholdView({ h }: { h: Household }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { c } = useTheme()
  const { canAdminister, meMember, activeId, switchTo } = useProfile()
  const [error, setError] = useState<string | null>(null)
  const full = h.members.length >= h.seats
  const owner = meMember?.role === 'owner'
  const without = h.members.filter((m) => m.covered === false)
  const b = useBilling()
  /** The number of people is changed in this app only when the plan was bought in it. Otherwise it is said, and there is no button. */
  const elsewhere = b.status && !b.byCode && !b.shut ? changedElsewhere(b.status, sourceHere()) : null
  const canAdd = owner && h.seats < MAX_PEOPLE && !b.byCode && !b.shut && !elsewhere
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
        <Notice tone="danger">
          {error}
        </Notice>
      ) : null}
      {canAdminister && without.length ? (
        <Notice tone="warn" action={canAdd ? <Button label="Add people to the plan" size="sm" variant="secondary" onPress={() => toPlan(Math.max(h.members.length, h.seats + 1))} style={{ alignSelf: 'flex-start' }} /> : undefined}>
          {h.placeHeld
            ? `The plan covers ${h.seats === 1 ? 'one person' : `${h.seats} people`} and one replacement in any 12 months, and that replacement is used. The free place opens a year after somebody left.`
            : `The plan covers ${h.seats === 1 ? 'one person' : `${h.seats} people`}, and ${h.members.length} are here. Places go to the owner first, then in the order people were added. When somebody leaves, the next one has the place, once in 12 months.`}{' '}
          For {without.length === 1 ? (without[0]!.name ?? 'one person') : `${without.length} people`} nothing new is sent. Nothing of theirs is deleted.{owner && elsewhere ? ` ${elsewhere}` : ''}
        </Notice>
      ) : meMember?.covered === false ? (
        <Notice tone="warn">The plan has no place for you right now. Nothing new is sent for you. The owner can add people to the plan, or you can choose a plan of your own under Plan in Settings.</Notice>
      ) : null}
      <Section title="People" note="Other adults' letters, replies and emails are private to them. The owner and admins see their totals only.">
        <Rows>
          {active.map((m, i) => (
            <MemberRow key={m.profileId} m={m} canAdminister={canAdminister} ownProfileReady={ownProfileReady} onRemove={() => void askRemove(m)} busy={remove.isPending && remove.variables?.profileId === m.profileId} last={i === active.length - 1} />
          ))}
        </Rows>
      </Section>

      {invited.length ? (
        <Section title="Pending invites" note="They join when they open the email, create their account and accept.">
          <Rows>
            {invited.map((m, i) => (
              <View key={m.profileId} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: i === invited.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
                <MemberIdentity m={m} />
                {canAdminister ? <Button label="Revoke" size="sm" variant="secondary" loading={remove.isPending && remove.variables?.profileId === m.profileId} onPress={() => void askRemove(m)} /> : null}
              </View>
            ))}
          </Rows>
        </Section>
      ) : null}

      {h.removed?.length ? (
        <Section title="Removed, data still held" note={full ? 'Every place is taken, so nobody can be restored right now.' : undefined}>
          <Rows>
            {h.removed.map((r, i) => (
              <Row key={r.profileId} label={r.name ?? 'A dependent'} detail={`Removed ${shortDate(r.removedAt)}. Their agent is stopped. Their data is deleted automatically on ${longDate(r.deleteAt)} unless you restore them or delete it sooner.`} last={i === h.removed!.length - 1}>
                <Actions>
                  <Button label="Restore" size="sm" variant="secondary" disabled={full} loading={restore.isPending && restore.variables === r.profileId} onPress={() => restore.mutate(r.profileId)} />
                  <Button label="Delete permanently" size="sm" variant="danger" onPress={() => router.push({ pathname: '/delete-account', params: { profile: r.profileId } })} />
                </Actions>
              </Row>
            ))}
          </Rows>
        </Section>
      ) : null}

      {!canAdminister ? (
        <Notice>Only the owner or an admin can invite people or add dependents.</Notice>
      ) : full ? (
        <Section title="Add someone">
          <Text tone="muted">
            {h.plan === 'free'
              ? 'No plan is on, so there is no place for anybody else.'
              : h.seats >= MAX_PEOPLE
                ? `Every place is taken. ${MOST_PEOPLE} Remove someone to invite another adult or add a dependent.`
                : owner
                  ? b.byCode || b.shut || elsewhere
                    ? `Every place on your plan is taken. ${elsewhere ? `${elsewhere} ` : ''}Remove someone to invite another adult or add a dependent.`
                    : 'Every place on your plan is taken. Add a person to the plan, and then invite an adult or add a dependent here.'
                  : 'Every place on the plan is taken. The owner can add people to it.'}
          </Text>
          {canAdd && !without.length ? <Button label={h.plan === 'free' ? 'See the plan' : 'Add a person to the plan'} onPress={() => toPlan(Math.max(h.members.length, h.seats) + (h.plan === 'free' ? 0 : 1))} style={{ alignSelf: 'flex-start' }} /> : null}
        </Section>
      ) : (
        <>
          <InviteAdult onDone={apply} />
          <AddDependent ownProfileReady={ownProfileReady} onDone={apply} />
        </>
      )}

      <Section title={owner ? 'Close the household' : 'Leave'}>
        <Text tone="muted">{owner ? 'As the owner, you can leave once everyone else has been removed.' : 'Leaving takes you off this plan. Your own profile and data stay with you.'}</Text>
        <Button label={owner ? 'Leave and close household' : 'Leave household'} variant="danger" size="sm" loading={leave.isPending} onPress={() => void askLeave()} style={{ alignSelf: 'flex-start' }} />
      </Section>
    </>
  )
}

function MemberRow({ m, canAdminister, ownProfileReady, onRemove, busy, last }: { m: HouseholdMember; canAdminister: boolean; ownProfileReady: boolean; onRemove: () => void; busy: boolean; last: boolean }) {
  const { c } = useTheme()
  const { activeId, switchTo } = useProfile()
  const viewingThis = m.isMe ? !activeId : activeId === m.profileId
  const canOpen = m.canManage && !m.isMe && m.kind === 'dependent'
  const open = async () => {
    await switchTo(m.isMe ? null : m.profileId)
    router.replace('/')
  }
  return (
    <View style={{ paddingVertical: space.lg, gap: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
        <MemberIdentity m={m} />
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {canOpen ? (
            <Button
              label={viewingThis ? 'Viewing' : m.onboardingStep === 'done' ? 'Open' : 'Set up'}
              size="sm"
              variant={viewingThis ? 'ghost' : 'secondary'}
              disabled={viewingThis || (!ownProfileReady && m.onboardingStep !== 'done')}
              accessibilityHint={`Switch to ${memberFirstName(m)}'s profile`}
              onPress={() => void open()}
            />
          ) : null}
          {m.isMe && activeId ? <Button label="Switch to me" size="sm" variant="secondary" onPress={() => void open()} /> : null}
          {canAdminister && !m.isMe && m.role !== 'owner' ? <Button label="Remove" size="sm" variant="ghost" loading={busy} onPress={onRemove} accessibilityLabel={`Remove ${m.name ?? 'member'}`} /> : null}
        </View>
      </View>
      {m.totals ? <TotalsLine totals={m.totals} who={m.isMe || m.canManage ? 'you' : 'them'} /> : !m.isMe && m.kind === 'adult' ? <Text variant="caption" tone="muted">Progress is private.</Text> : null}
      {canOpen && m.relationship === 'managed_adult' && m.onboardingStep === 'done' ? <ShareLink m={m} /> : null}
      {canOpen && !ownProfileReady && m.onboardingStep !== 'done' ? (
        <Text variant="caption">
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
        <Text variant="caption" aria-live="polite">
          Link sent to {sentTo}. It works for 90 days.
        </Text>
      ) : null}
      {open ? (
        <>
          <Field label={`${first}'s email`} value={email} onChangeText={setEmail} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="off" autoCorrect={false} error={errorText(send.error)} help="Used once to send the link. Sepia does not keep it." />
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
            <Button label="Send the link" size="sm" disabled={!valid} loading={send.isPending} onPress={() => send.mutate()} />
            <Button label="Cancel" size="sm" variant="ghost" onPress={() => setOpen(false)} />
          </View>
        </>
      ) : (
        <Button label={sentTo ? 'Send a new link' : `Send ${first} their link`} size="sm" variant="secondary" onPress={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} />
      )}
    </View>
  )
}

function InviteAdult({ onDone }: { onDone: (h: Household) => void }) {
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
    <Section title="Invite an adult" note="They get an email, create their own account and sign their own authorization. You'll see their totals only.">
      <Field label="Their email" value={email} onChangeText={setEmail} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="off" autoCorrect={false} error={errorText(invite.error)} />
      <Disclosure field="inviteEmail" />
      <View style={{ gap: 6 }}>
        <Text variant="micro" tone="muted">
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
        <Text variant="caption" tone="muted">
          {role === 'admin' ? 'Admins can invite people and manage dependents.' : 'Members have their own protection and can leave at any time.'}
        </Text>
      </View>
      {sentTo ? (
        <Text variant="callout" aria-live="polite">
          Invite sent to {sentTo}.
        </Text>
      ) : null}
      <Button label="Send invite" disabled={!valid} loading={invite.isPending} onPress={() => invite.mutate()} style={{ alignSelf: 'flex-start' }} />
    </Section>
  )
}

function AddDependent({ ownProfileReady, onDone }: { ownProfileReady: boolean; onDone: (h: Household) => void }) {
  const [legalName, setLegalName] = useState('')
  const [relationship, setRelationship] = useState<'child' | 'managed_adult'>('child')
  const [attest, setAttest] = useState(false)
  const [added, setAdded] = useState<string | null>(null)
  const add = useMutation({
    // The words shown below are the same ones the API stores (one text, in @sepia/contracts). The version goes along,
    // so the API can refuse a page that showed older words.
    mutationFn: () => api.addDependent({ legalName: legalName.trim().replace(/\s+/g, ' '), relationship, attest: true, statementVersion: ATTESTATION_VERSION }),
    onSuccess: (h) => {
      haptics.success()
      setAdded(legalName.trim().split(/\s+/)[0] ?? null)
      setLegalName('')
      setAttest(false)
      onDone(h)
    },
  })
  const words = legalName.trim().split(/\s+/).filter(Boolean)
  const valid = attest && words.length >= 2 && DependentInput.safeParse({ legalName: legalName.trim(), relationship, attest: true, statementVersion: ATTESTATION_VERSION }).success
  const statement = ATTESTATION_TEXT[relationship]
  return (
    <Section title="Add a dependent" note="A child, or an adult you care for who doesn't have their own login. You manage their profile and sign for them.">
      {!ownProfileReady ? <Notice tone="warn">Finish setting up your own profile first. You sign a dependent's authorization with your own saved legal name.</Notice> : null}
      <Field label="Their full legal name" value={legalName} onChangeText={setLegalName} placeholder="e.g. Maya Grace Rivera" autoCapitalize="words" autoCorrect={false} autoComplete="off" maxLength={120} error={errorText(add.error)} />
      <Disclosure field="legalName" />
      <View style={{ gap: 6 }}>
        <Text variant="micro" tone="muted">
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
      <Button label="Add dependent" disabled={!valid || !ownProfileReady} loading={add.isPending} onPress={() => add.mutate()} style={{ alignSelf: 'flex-start' }} />
      {/* On a phone the list of people is far above this button. */}
      {NATIVE && added && !legalName ? (
        <Text variant="callout" accessibilityLiveRegion="polite">
          {added} is added. Go to the top of this page and choose “Set up” beside the name.
        </Text>
      ) : null}
    </Section>
  )
}
