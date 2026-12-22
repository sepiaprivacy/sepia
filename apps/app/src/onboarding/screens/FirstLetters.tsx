import { useMemo } from 'react'
import { View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PACE } from '@sepia/brand'
import { letter, newRequest, type Broker, type JurisdictionId } from '@sepia/core'
import { api, queryKeys } from '../../api'
import { Text } from '../../components/Text'
import { COVERAGE_LABEL, FAMOUS_BROKERS } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

export const FIRST_BATCH = 20

/** Preview of the real first letter, rendered by @sepia/core from the person's own details. */
export function LetterScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me() })
  const customer = me.data?.customer
  const target = FAMOUS_BROKERS[0]!
  const preview = useMemo(() => {
    const broker: Broker = { id: target.id, name: target.name, email: target.email ?? undefined, domains: target.domains, sources: ['ca'] }
    const jurisdiction = (customer?.jurisdiction ?? ctl.data.jurisdiction ?? 'us-other') as JurisdictionId
    const verified = customer?.knownEmails.filter((e) => e.verifiedAt).map((e) => e.address) ?? []
    return letter({
      kind: 'request',
      broker,
      now: Date.now(),
      request: newRequest('req-1f2e3d4c', broker.id, jurisdiction),
      profile: {
        legalName: customer?.legalName ?? ctl.data.legalName,
        replyTo: customer?.mailbox ?? 'your privacy address',
        knownEmails: verified.length ? verified : (customer?.knownEmails.map((e) => e.address) ?? []),
        city: customer?.city ?? (ctl.data.city || undefined),
        region: customer?.region ?? undefined,
        country: customer?.country ?? undefined,
        jurisdiction,
      },
    })
  }, [customer, ctl.data, target])
  return (
    <Step footer={<Cta label="Looks good" onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={`Here's ${who.your} first letter, to ${target.display}.`} highlight={target.display} />
        <Lead>
          It goes out in {who.your} name, from {who.your} privacy address. The wording comes from fixed templates for the law where {who.dep ? `${who.first} lives` : 'you live'} — the AI never improvises legal text.
        </Lead>
      </View>
      <Reveal delay={150}>
        <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, overflow: 'hidden' }} accessibilityLabel="Letter preview">
          <View style={{ padding: space.lg, gap: 4, backgroundColor: c.sunken }}>
            <MetaLine k="From" v={preview.from} />
            <MetaLine k="To" v={preview.to} />
            <MetaLine k="Subject" v={preview.subject} strong />
          </View>
          <View style={{ padding: space.lg }}>
            <Text variant="callout" selectable style={{ lineHeight: 22 }}>
              {preview.body}
            </Text>
          </View>
        </View>
      </Reveal>
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
        <Ionicons name="lock-closed-outline" size={16} color={c.muted} />
        <Text variant="caption" tone="muted" style={{ flex: 1 }}>
          Letters never include an ID, a birth date or a phone number. Brokers must verify you with what they already hold.
        </Text>
      </View>
    </Step>
  )
}

function MetaLine({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.sm }}>
      <Text variant="caption" tone="faint" style={{ width: 56 }}>
        {k}
      </Text>
      <Text variant="caption" style={{ flex: 1, fontWeight: strong ? '700' : '500' }} numberOfLines={strong ? 3 : 1}>
        {v}
      </Text>
    </View>
  )
}

export function ApproveScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const batch = FAMOUS_BROKERS.slice(0, FIRST_BATCH)
  const approve = useMutation({
    mutationFn: () => api.approveFirstLetters(),
    onSuccess: (me) => {
      qc.setQueryData(queryKeys.me, me)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      haptics.success()
      ctl.next()
    },
  })
  return (
    <Step
      footer={
        <>
          <Cta label={`Approve and send ${FIRST_BATCH} letters`} icon="paper-plane" loading={approve.isPending} onPress={() => approve.mutate()} />
          {approve.error ? (
            <Text tone="danger" variant="caption" center role="alert">
              {approve.error instanceof Error ? approve.error.message : 'Could not approve. Try again.'}
            </Text>
          ) : null}
        </>
      }
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
        <Sepia pose="neutral" size={96} />
        <View style={{ flex: 1 }}>
          {who.dep ? (
            <Headline text={`Ready to send ${who.first}'s first ${FIRST_BATCH}?`} highlight={`first ${FIRST_BATCH}`} />
          ) : (
            <Headline text={`${first ? `${first}, ready` : 'Ready'} to send the first ${FIRST_BATCH}?`} highlight={`first ${FIRST_BATCH}`} />
          )}
        </View>
      </View>
      <Lead>
        Your agent starts with the biggest names, then sends {PACE.yearly.lettersPerDay} a day on a yearly plan ({PACE.monthly.lettersPerDay} a day on a monthly plan) until all {COVERAGE_LABEL} brokers have heard from you.
      </Lead>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} accessibilityLabel={`First letters go to ${batch.map((b) => b.display).join(', ')}`}>
        {batch.map((b, i) => (
          <Reveal key={b.id} delay={i * 40}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
              <Ionicons name="mail-outline" size={13} color={c.brand} />
              <Text variant="caption">{b.display}</Text>
            </View>
          </Reveal>
        ))}
      </View>
      <Text variant="caption" tone="faint">
        You can pause your agent at any time in Settings.
      </Text>
    </Step>
  )
}
