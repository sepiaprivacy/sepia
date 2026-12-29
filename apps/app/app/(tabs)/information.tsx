import { useState } from 'react'
import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import type { InfoItem } from '@sepia/contracts'
import { LAWS } from '@sepia/core'
import { useAuditOnly, useInformation, useMe } from '../../src/api'
import { useExportData } from '../../src/account/useExportData'
import { Engines } from '../../src/case/web'
import { DisclosureEntry } from '../../src/components/Disclosure'
import { LinkRow } from '../../src/components/Linked'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, Button, Dashes, ErrorState, Link, Notice, Section } from '../../src/components/ui'
import { config } from '../../src/lib/config'
import { longDate, nf, noLettersEmailWarning } from '../../src/lib/format'
import { PRIVACY_URL } from '../../src/lib/links'
import { listed, many, onDay, upper } from '../../src/lib/say'
import { Entry, NoTrail, Trail } from '../../src/profile/Entry'
import { People } from '../../src/profile/People'
import { useProfile } from '../../src/profile/ProfileProvider'
import { useLayout } from '../../src/theme/ThemeProvider'
import { useWaitlistClosed } from '../../src/waitlist'

/** What do you know about me, and who sees it? Each thing with its value or an empty line, in groups by who gets to see it. */
export default function Information() {
  const { add } = useLocalSearchParams<{ add?: string }>()
  const q = useInformation()
  const me = useMe().data
  const { activeId } = useProfile()
  const { wide } = useLayout()
  const auditOnly = useAuditOnly()
  const exporter = useExportData()
  const [said, setSaid] = useState<{ group: string | undefined; field: string; words: string } | null>(null)
  const d = q.data
  const top = <People />
  if (!d) return <Screen top={top} title={q.error ? 'Your information.' : 'One moment.'}>{q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}</Screen>
  const items = d.groups.flatMap((g) => g.items)
  const first = items.find((i) => i.value !== null)?.id ?? null
  // From a link that asks for one detail: the first empty line of its kind is open.
  const wanted = add ? (items.find((i) => i.field === add && i.value === null) ?? items.find((i) => i.field === add)) : null
  const change = wanted && wanted.value !== null ? wanted.id : null
  const you = d.about ?? 'you'
  const say = (item: InfoItem) => (words: string | null) => setSaid(words ? { group: d.groups.find((g) => g.items.some((i) => i.id === item.id))?.id, field: item.field, words } : null)
  // In the group it stood in, or where that kind of thing stands now.
  const holds = d.groups.filter((g) => g.items.some((i) => i.field === said?.field))
  const home = holds.find((g) => g.id === said?.group) ?? holds[0]
  const { signed, kept } = d
  const law = me?.customer?.jurisdiction ? LAWS[me.customer.jurisdiction] : null
  const noEmail = noLettersEmailWarning(me?.customer, d.about ?? undefined)
  const counts = ([['letter', kept.letters], ['reply', kept.replies], ['form', kept.forms], ['picture', kept.pictures], ['search', kept.searches]] as const).filter(([, n]) => n).map(([k, n]) => `${nf(n)} ${k === 'reply' ? many(n, 'reply', 'replies') : k === 'search' ? many(n, 'search', 'searches') : many(n, k)}`)
  return (
    <Screen
      top={top}
      title={`What we know about ${you}, and who gets to see it.`}
      lead="An empty line is something you have not given us."
      first={change ?? first}
      opened={!!change}
      proof={(id) => {
        const i = items.find((x) => x.id === id)
        return i?.value ? <Trail key={i.id} item={i} name={d.about} start={i.id === change ? 'change' : null} onSaid={say(i)} /> : null
      }}
      ink={wide ? <NoTrail /> : undefined}
      inkLabel="Where it goes"
      onRefresh={() => q.refetch()}
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {auditOnly ? <Notice>This install only searches. Names and places are typed into the sites that are searched. Nothing else leaves this computer.</Notice> : null}
      {d.groups.map((g) =>
        g.items.length ? (
          <Section key={g.id} title={g.title}>
            {g.id === 'companies' && law && !law.binding ? <Text variant="small">We have no privacy law on file for this place, so letters are polite requests.</Text> : null}
            {g.id === 'companies' && noEmail && signed.at ? <Text variant="small">{noEmail}</Text> : null}
            <View style={{ marginVertical: -4 }}>
              {g.items.map((i, k) => (
                <View key={i.id}>
                  <Entry item={i} name={d.about} start={wanted?.id === i.id} onSaid={say(i)} />
                  {/* Where the thing stood or stands now: that is where they are looking. */}
                  {said?.field === i.field && g === home && g.items[k + 1]?.field !== i.field ? (
                    <Text variant="small" accessibilityLiveRegion="polite" aria-live="polite" style={{ paddingVertical: 8 }}>
                      {said.words}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          </Section>
        ) : null,
      )}

      {d.engines ? <Engines engines={d.engines} name={d.about} /> : null}

      {signed.required ? (
        <Section title="What you signed">
          <View style={{ gap: 3 }}>
            <Text variant="item">{signed.at ? `The authorization, ${longDate(signed.at)}` : signed.revokedAt ? `You took it back ${onDay(signed.revokedAt)}` : 'Nothing yet'}</Text>
            <Text variant="small" tone="muted">
              {signed.at ? `It lets us act in ${d.about ? `${d.about}’s` : 'your'} name. Signed by ${signed.by}.` : signed.stoppedAt ? `Only ${you} can allow it again, from the private link we emailed.` : 'Nothing is sent in your name until you sign.'}
            </Text>
          </View>
          <Actions>
            <Link label={signed.at ? 'Read it, or take it back' : signed.stoppedAt ? 'See the history' : 'Read and sign'} onPress={() => router.push(signed.at || signed.revokedAt || d.step === 'done' ? '/authorization' : { pathname: '/onboarding', params: { step: 'authorize' } })} />
          </Actions>
        </Section>
      ) : null}

      <Section title="What we keep as proof">
        <Text tone="muted">{`${counts.length ? `${upper(listed(counts))}.` : 'Letters, replies, forms and pictures of your pages, once there are any.'} All of it is encrypted, and deleted with your account.`}</Text>
        <Text tone="muted">{`Never asked for and never kept: ${listed(d.never.map((x) => (/^Social/.test(x) ? x : x.charAt(0).toLowerCase() + x.slice(1))))}.`}</Text>
        <Everything />
      </Section>

      <Section title="Take it with you, or erase it">
        <Actions>
          <Button label="Download everything" variant="secondary" loading={exporter.pending} disabled={!d.export.left} onPress={exporter.run} />
          <Link label={d.about ? `Delete ${d.about}’s data` : 'Delete my account'} onPress={() => router.push(activeId ? { pathname: '/delete-account', params: { profile: activeId } } : '/delete-account')} />
        </Actions>
        <Text variant="small" tone="muted">
          {d.export.left ? `Everything on this page, and every letter, reply and picture.${config.mode === 'self' ? '' : ' We email you each time, in case it was not you.'}` : `Downloaded ${d.export.perHour} times in the last hour. Try again a little later.`}
        </Text>
        {exporter.note ? <Notice tone={exporter.note.tone}>{exporter.note.text}</Notice> : null}
      </Section>
    </Screen>
  )
}

/** The rest of what there is to know: the companies that work for us, and the few details that are not about the search. */
function Everything() {
  // Sign-ups are open: nobody can join a waitlist any more. The privacy policy covers who did before.
  const waitlist = useWaitlistClosed() === true
  const [open, setOpen] = useState(false)
  return (
    <>
      <Link role="button" label="Who works for us, and the fine print" expanded={open} onPress={() => setOpen(!open)} style={{ marginTop: -6 }} />
      {open ? (
        <View style={{ gap: 18 }}>
          {config.mode === 'self' ? (
            <Text tone="muted">You run Sepia yourself. Your mailbox and the AI provider you chose see what a step needs, and nobody else works for you.</Text>
          ) : (
            <>
              <Text tone="muted">A few companies process your details so that we can work: the email provider that delivers your letters, the hosting provider, and the AI providers that read a company’s reply, fill in a web form and read a search page. They receive what that step needs. For a form that is your name, place, the mailbox we keep for you, the emails in your letters, and a birth detail only for a site that requires it.</Text>
              <LinkRow label="The privacy policy names them" url={PRIVACY_URL} />
            </>
          )}
          <Text tone="muted">We also keep:</Text>
          <Dashes
            items={[
              'The exact text you signed, the name you typed, the time, your IP address and your browser. It proves that you authorized the letters.',
              'For each device: when it signed in, a device label such as “Chrome on Mac” and the network part of its IP address. Settings has the list.',
              'Pages that may be you: what they showed and a picture, so that you can say whether it is you. “Not me” erases them.',
            ]}
          />
          <Text tone="muted">Asked for only in a few places:</Text>
          <DisclosureEntry field="inviteEmail" />
          <DisclosureEntry field="productUpdates" />
          {waitlist ? <DisclosureEntry field="waitlistEmail" /> : null}
        </View>
      ) : null}
    </>
  )
}
