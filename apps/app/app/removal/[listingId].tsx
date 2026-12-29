import { Stack, useLocalSearchParams } from 'expo-router'
import { useMutation } from '@tanstack/react-query'
import { View } from 'react-native'
import type { PageStory } from '@sepia/contracts'
import { api, usePageStory, usePeopleSearch, useRefresh } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { useConfirm } from '../../src/components/Confirm'
import { useOpenLink } from '../../src/components/Linked'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { ErrorState, Link, Section } from '../../src/components/ui'
import { Wrong } from '../../src/frame/Answered'
import { SaveFile } from '../../src/frame/SaveFile'
import { Cap, PageSheet, ProofSheet } from '../../src/frame/sheets'
import { Statement, Statements } from '../../src/frame/Statement'
import { haptics } from '../../src/lib/haptics'
import { notMeAsk } from '../../src/lib/words'
import { Day, onDay, shortDay } from '../../src/lib/say'
import { time } from '../../src/lib/format'
import { useDependentName } from '../../src/profile/ProfileProvider'

/** The page's own answer: where it stands today, never more than was checked. */
export function removalSaid(d: PageStory, name: string | null): string {
  const you = name ?? 'you'
  const site = d.site.name
  if (!d.page) return `The page on ${site} was not ${you}.`
  switch (d.today.standing) {
    case 'gone':
      return `${site} no longer shows ${you}.`
    case 'back':
      return `${site} shows ${you} again.`
    case 'maybe':
      return `${site} may show ${you}.`
    case 'needs_you':
      return `${site} waits for ${name ? `something about ${name}` : 'something from you'}.`
    case 'stuck':
      return `We could not get ${you} off ${site} yet.`
    case 'not_seen':
      return `We asked ${site}, and could not look since.`
    case 'asked':
      return `We asked ${site} to take ${you} down.`
    default:
      return `${site} shows ${you}.`
  }
}

/** What stands under it: the day, and what the sentence does not say yet. */
function leadOf(d: PageStory): string {
  const { said, at, standing } = d.today
  if (!at) return said
  // The title says that it is gone. Here stands when we looked, and whether a new search agrees.
  if (standing === 'gone') return `We opened the page again ${onDay(at)}. ${/A new search/.test(said) ? 'A new search of the site did not find it either.' : 'A new search of the site has not confirmed it yet.'}`
  // The sentence itself says that we asked.
  return standing === 'asked' ? `That was ${onDay(at)}. ${said.replace(/^[^.]+\.\s*/, '') || 'We have not seen yet whether it is gone.'}` : said
}

/** One page of a site, from the day it was found: what was done, and the proof of each step. */
export default function Removal() {
  const gate = useAuthGate()
  const { listingId } = useLocalSearchParams<{ listingId: string }>()
  const q = usePageStory(gate ? '' : (listingId ?? ''))
  const name = useDependentName()
  const refresh = useRefresh()
  const open = useOpenLink()
  const confirm = useConfirm()
  const site = usePeopleSearch().data?.sites.find((s) => s.siteId === q.data?.site.id)
  const notMe = useMutation({
    mutationFn: () => api.confirmListing(listingId!, false),
    onSuccess: () => {
      haptics.success()
      void refresh()
    },
  })
  if (gate) return gate
  const d = q.data
  if (!d) return <Screen deep title={q.error ? undefined : 'One moment.'}>{q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}</Screen>
  const last = [...d.steps].reverse().find((s) => s.proof)
  // A step we cannot take: the site's own page is one press away.
  const yourself = d.today.standing !== 'gone' && site?.optOutUrl && /^https:/.test(site.optOutUrl) ? site.optOutUrl : null
  return (
    <>
      <Stack.Screen options={{ title: d.site.name }} />
      <Screen
        deep
        title={removalSaid(d, name)}
        lead={leadOf(d)}
        first={last?.id ?? null}
        opened
        proof={(id) => {
          const s = d.steps.find((x) => x.id === id)
          return s?.proof ? (
            <>
              <Cap title={s.title}>{`${Day(s.at)}, ${time(s.at)}`}</Cap>
              {s.what === 'found' && d.page ? <PageSheet page={d.page} /> : <ProofSheet proof={s.proof} at={s.at} name={name} />}
            </>
          ) : null
        }}
        onRefresh={() => q.refetch()}
      >
        <Section title="What happened">
          <Statements>
            {d.steps.map((s) => (
              <Statement key={s.id} id={s.id} when={shortDay(s.at)} title={s.title} detail={s.detail} />
            ))}
          </Statements>
        </Section>
        {d.next ? (
          <Section title="What comes next">
            <Text tone="muted">{d.next}</Text>
            {yourself ? <Link label={`Ask ${d.site.name} yourself`} onPress={() => void open(yourself)} style={{ marginTop: -8 }} /> : null}
          </Section>
        ) : null}
        {d.notMe ? (
          <View style={{ gap: 4 }}>
            <Link role="button" label={`This was not ${name ?? 'me'}`} busy={notMe.isPending} onPress={async () => (await confirm(notMeAsk(name))) && notMe.mutate()} />
            <Wrong error={notMe.error} />
          </View>
        ) : null}
        <SaveFile kind="page" id={d.listingId} />
      </Screen>
    </>
  )
}
