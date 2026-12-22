import { View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys } from '../../api'
import { Text } from '../../components/Text'
import { Button } from '../../components/ui'
import { COVERAGE_LABEL } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { brandName, firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

/**
 * What the person approves is what is sent. The first letter and the list of who is written to first both come from
 * the server (GET /api/onboarding/letter-preview), made by the code that sends them: the same queue, the same
 * details, the same template. The app builds neither.
 */
function usePreview() {
  return useQuery({ queryKey: queryKeys.letterPreview, queryFn: () => api.letterPreview(), staleTime: 0 })
}

/** How many letters go out on the first day, once the server has said. Null until then. */
export function useFirstBatch(): number | null {
  const preview = usePreview().data
  return preview ? Math.min(preview.perDay, preview.total) : null
}

/** The first letter, exactly as it will go out. */
export function LetterScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const preview = usePreview()
  const l = preview.data?.letter ?? null
  // The short name people know the company by; the letter itself uses the legal name.
  const to = l ? brandName(l.broker) : ''
  return (
    <Step footer={<Cta label="Looks good" disabled={!preview.data} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        {l ? <Headline text={`Here's ${who.your} first letter, to ${to}.`} highlight={to} /> : <Headline text={`${who.Your} first letter`} highlight="first letter" />}
        <Lead>
          This is the letter as it will be sent, from {who.your} privacy address. The wording comes from fixed templates for the law where {who.dep ? `${who.first} lives` : 'you live'}. The AI never writes legal text.
        </Lead>
      </View>
      {l ? (
        <Reveal delay={150}>
          <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, overflow: 'hidden' }} accessibilityLabel="Letter preview">
            <View style={{ padding: space.lg, gap: 4, backgroundColor: c.sunken }}>
              <MetaLine k="From" v={l.from} />
              <MetaLine k="To" v={l.to} />
              <MetaLine k="Subject" v={l.subject} strong />
            </View>
            <View style={{ padding: space.lg }}>
              <Text variant="callout" selectable style={{ lineHeight: 22 }}>
                {l.body}
              </Text>
            </View>
          </View>
        </Reveal>
      ) : preview.error ? (
        <View style={{ gap: space.sm }}>
          <Text tone="danger" role="alert">
            {preview.error instanceof Error ? preview.error.message : 'Could not load the letter.'}
          </Text>
          <Button size="sm" variant="ghost" label="Try again" onPress={() => void preview.refetch()} />
        </View>
      ) : (
        <Text tone="muted">{preview.data ? 'There is no broker left to write to by email.' : 'Writing the letter…'}</Text>
      )}
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
        <Ionicons name="lock-closed-outline" size={16} color={c.muted} />
        <Text variant="caption" tone="muted" style={{ flex: 1 }}>
          This letter lists only the details shown above: no ID, no birth date, no phone number, and only the email addresses you put in letters.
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
  const preview = usePreview()
  // The brokers the first day's letters really go to, in the order they are sent.
  const batch = preview.data?.first ?? []
  const n = batch.length
  const perDay = preview.data?.perDay ?? 0
  const letters = `${n} ${n === 1 ? 'letter' : 'letters'}`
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
          <Cta label={n ? `Approve and send ${letters}` : 'Approve and start'} icon="paper-plane" loading={approve.isPending} disabled={!preview.data} onPress={() => approve.mutate()} />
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
            <Headline text={n ? `Ready to send ${who.first}'s first ${n}?` : `Ready to start for ${who.first}?`} highlight={n ? `first ${n}` : 'start'} />
          ) : (
            <Headline text={n ? `${first ? `${first}, ready` : 'Ready'} to send the first ${n}?` : `${first ? `${first}, ready` : 'Ready'} to start?`} highlight={n ? `first ${n}` : 'start'} />
          )}
        </View>
      </View>
      <Lead>
        Your agent starts with people-search sites, then the brokers with the most deletion requests on record.{perDay ? ` It sends ${perDay} letters a day until all ${COVERAGE_LABEL} brokers have heard from you.` : ''}
      </Lead>
      {n ? (
        <>
          <Text variant="caption" tone="muted">
            The first {letters} go to these, in this order:
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} accessibilityLabel={`First letters go to ${batch.map((b) => brandName(b.name)).join(', ')}`}>
            {batch.map((b, i) => (
              <Reveal key={b.id} delay={i * 40}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
                  <Ionicons name="mail-outline" size={13} color={c.brand} />
                  <Text variant="caption">{brandName(b.name)}</Text>
                </View>
              </Reveal>
            ))}
          </View>
        </>
      ) : preview.error ? (
        <View style={{ gap: space.sm }}>
          <Text tone="danger" role="alert">
            {preview.error instanceof Error ? preview.error.message : 'Could not load the list.'}
          </Text>
          <Button size="sm" variant="ghost" label="Try again" onPress={() => void preview.refetch()} />
        </View>
      ) : null}
      <Text variant="caption" tone="faint">
        You can pause your agent at any time in Settings.
      </Text>
    </Step>
  )
}
