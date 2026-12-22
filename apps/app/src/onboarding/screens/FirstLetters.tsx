import { useMemo } from 'react'
import { ActivityIndicator, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LAWS, letter, newRequest, type Broker, type JurisdictionId } from '@sepia/core'
import { api, queryKeys, useFirstLetters } from '../../api'
import { Text } from '../../components/Text'
import { Notice } from '../../components/ui'
import { Sepia } from '../../guide/Sepia'
import { brandName, firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

/**
 * Preview of the real first letter: the first company on the list the server will send to, rendered by @sepia/core
 * from the person's own saved details, so what is shown is what goes out.
 */
export function LetterScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me() })
  const first = useFirstLetters()
  const customer = me.data?.customer
  const target = first.data?.first[0]
  const jurisdiction = (customer?.jurisdiction ?? ctl.data.jurisdiction ?? 'us-other') as JurisdictionId
  const preview = useMemo(() => {
    if (!target || !customer) return null
    const broker: Broker = { id: target.brokerId, name: target.name, email: target.email ?? undefined, domains: target.site ? [target.site] : [], sources: [] }
    return letter({
      kind: 'request',
      broker,
      now: Date.now(),
      request: newRequest('req-preview', broker.id, jurisdiction),
      profile: {
        legalName: customer.legalName ?? ctl.data.legalName,
        replyTo: customer.mailbox ?? 'your privacy address',
        // Exactly what a letter lists: confirmed addresses only.
        knownEmails: first.data?.emails ?? [],
        city: customer.city ?? undefined,
        region: customer.region ?? undefined,
        country: customer.country ?? undefined,
        jurisdiction,
      },
    })
  }, [customer, ctl.data.legalName, target, first.data?.emails, jurisdiction])
  const binding = LAWS[jurisdiction].binding
  return (
    <Step footer={<Cta label="Looks good" disabled={!preview} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={target ? `Here's ${who.your} first letter, to ${brandName(target.name)}.` : `Here's ${who.your} first letter.`} highlight={target ? brandName(target.name) : 'first letter'} />
        <Lead>
          It goes out in {who.your} name, from {who.your} privacy address. The wording is a fixed template for the place where {who.dep ? `${who.first} lives` : 'you live'}. No AI writes it.
          {binding ? '' : ' No law there gives a right to deletion, so it asks and does not demand.'}
        </Lead>
      </View>
      {preview ? (
        <Reveal delay={150}>
          <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, overflow: 'hidden' }} accessibilityLabel="Letter preview">
            <View style={{ padding: space.lg, gap: 4, backgroundColor: c.sunken }}>
              <MetaLine k="From" v={preview.from} />
              <MetaLine k="To" v={preview.to} />
              <MetaLine k="Subject" v={preview.subject.replace('[req-preview]', '')} strong />
            </View>
            <View style={{ padding: space.lg }}>
              <Text variant="callout" selectable style={{ lineHeight: 22 }}>
                {preview.body.replace(/req-preview/g, '(its reference)')}
              </Text>
            </View>
          </View>
        </Reveal>
      ) : first.error ? (
        <Notice tone="danger" icon="alert-circle-outline">
          The letter could not be loaded. Check your connection and try again.
        </Notice>
      ) : (
        <ActivityIndicator color={c.brand} />
      )}
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}>
        <Ionicons name="lock-closed-outline" size={16} color={c.muted} style={{ marginTop: 2 }} />
        <Text variant="caption" tone="muted" style={{ flex: 1 }}>
          Every letter says who {who.dep ? `${who.first} is` : 'you are'}: the name, the place, and the email addresses you chose. That is what the broker needs to find the record, and it is all a letter contains. Never an ID or a birth date.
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

/**
 * Approval. The companies named are the ones the server sends to first, in its sending order, and the number on the
 * button is the number that goes on day one.
 */
export function ApproveScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const q = useFirstLetters()
  const batch = q.data?.first ?? []
  const n = batch.length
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
          <Cta label={n ? `Approve and send ${n} letter${n === 1 ? '' : 's'}` : 'Approve and start'} icon="paper-plane" disabled={!q.data} loading={approve.isPending} onPress={() => approve.mutate()} />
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
            <Headline text={`Ready to send ${who.first}'s first letters?`} highlight="first letters" />
          ) : (
            <Headline text={`${first ? `${first}, ready` : 'Ready'} to send the first letters?`} highlight="first letters" />
          )}
        </View>
      </View>
      {q.data ? (
        <>
          <Lead>
            These {n} go first, today. After that about {q.data.perDay} a day, until all {q.data.byEmail} companies that take requests by email have heard from {who.dep ? who.first : 'you'}.
            {q.data.byForm ? ` Another ${q.data.byForm} only take a web form: your agent tries those a few a day.` : ''}
          </Lead>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} accessibilityLabel={`First letters go to ${batch.map((b) => brandName(b.name)).join(', ')}`}>
            {batch.map((b, i) => (
              <Reveal key={b.brokerId} delay={i * 40}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
                  <Ionicons name="mail-outline" size={13} color={c.brand} />
                  <Text variant="caption">{brandName(b.name)}</Text>
                </View>
              </Reveal>
            ))}
          </View>
          {q.data.emails.length ? (
            <Notice icon="at-outline">Each letter lists: {q.data.emails.join(', ')}.</Notice>
          ) : (
            <Notice tone="warn" icon="alert-circle-outline">
              {q.data.unconfirmed.length
                ? `No email address is confirmed yet, so these letters carry the name and place only. ${q.data.unconfirmed.join(', ')} will be listed once its confirmation link is opened.`
                : 'You chose no email address, so these letters carry the name and place only. Some brokers will not find a record that way.'}
            </Notice>
          )}
        </>
      ) : q.error ? (
        <Notice tone="danger" icon="alert-circle-outline">
          The list could not be loaded. Check your connection and try again.
        </Notice>
      ) : (
        <ActivityIndicator color={c.brand} />
      )}
      <Text variant="caption" tone="faint">
        You can pause your agent at any time in Settings.
      </Text>
    </Step>
  )
}
