import { Pressable, View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { NoAnswerWhy, PeopleSearchReport, SearchReport, SearchSite } from '@sepia/contracts'
import { api, queryKeys, useAsks, usePeopleSearch, useRefresh, useSearchReport } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Caret, ErrorState, Link, Section, underline } from '../../src/components/ui'
import { Wrong } from '../../src/frame/Answered'
import { SaveFile } from '../../src/frame/SaveFile'
import { Asked, Yourself } from '../../src/frame/Asked'
import { Cap, PageSheet } from '../../src/frame/sheets'
import { Statement, Statements, UnderRow } from '../../src/frame/Statement'
import { useLaid } from '../../src/frame/laid'
import { nf, time } from '../../src/lib/format'
import { listed, many, Num, num, onDay, upper } from '../../src/lib/say'
import { useDependentName } from '../../src/profile/ProfileProvider'
import { pageLine } from '../../src/lib/reports'
import { useTheme } from '../../src/theme/ThemeProvider'

const WHY: Record<NoAnswerWhy, string> = { human_check: 'Asked for a human check', wants_first: 'Want an agreement, an email address, a card or an account first', turned_away: 'Refused to let us look', unreadable: 'Could not be read', ours: 'Could not be searched, because of us' }

/** One search: when, what we looked for, what each site answered and what was found. The counts are of that day and never change. */
export default function Search() {
  const gate = useAuthGate()
  const asked = useLocalSearchParams<{ id: string; site?: string; part?: string }>()
  const people = usePeopleSearch()
  // Old links and Home's own name no search: they mean the newest one.
  const id = asked.id === 'newest' ? (people.data?.scan?.id ?? '') : (asked.id ?? '')
  const q = useSearchReport(gate ? '' : id)
  if (gate) return gate
  if (asked.id === 'newest' && people.data && !people.data.scan) return <NoneYet />
  const d = q.data
  if (!d) return <Screen deep title={q.error ? undefined : 'One moment.'}>{q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}</Screen>
  return <Report d={d} now={people.data} wanted={asked.site ?? null} part={asked.part} refetch={() => q.refetch()} />
}

function NoneYet() {
  return (
    <Screen deep title="We have not searched yet." lead="A search goes through sites that publish people’s names, addresses and family.">
      <Again first />
    </Screen>
  )
}

/** Start a search now. */
function Again({ first }: { first?: boolean }) {
  const qc = useQueryClient()
  const refresh = useRefresh()
  const go = useMutation({
    mutationFn: () => api.startScan(),
    onSuccess: (r: PeopleSearchReport) => {
      qc.setQueryData(queryKeys.peopleSearch, r)
      void refresh()
      if (r.scan) router.replace({ pathname: '/search/[id]', params: { id: r.scan.id } })
    },
  })
  return (
    <View style={{ gap: 6 }}>
      {first ? <Button label="Search now" loading={go.isPending} onPress={() => go.mutate()} style={{ alignSelf: 'flex-start' }} /> : <Link role="button" quiet label="Search again now" busy={go.isPending} onPress={() => (go.isPending ? undefined : go.mutate())} />}
      <Wrong error={go.error} otherwise="The search could not be started. Try again." />
    </View>
  )
}

function said(d: SearchReport, you: string): string {
  if (d.status === 'running') return `We are looking for ${you} on ${d.sites} sites.${d.pageSites ? ` ${Num(d.pageSites)} ${many(d.pageSites, 'shows', 'show')} ${you} so far.` : ''}`
  const when = upper(onDay(d.startedAt))
  if (!d.pages) return d.answered ? `${when}, no site that answered showed ${you}.` : 'No site gave an answer that day.'
  return `${when}, ${num(d.pages)} ${many(d.pages, 'page')} showed ${you}.`
}

function since(d: SearchReport): string {
  if (!d.pages) return ''
  if (d.gone === d.pages) return d.pages === 1 ? 'It is gone today.' : 'All of them are gone today.'
  const asked = d.found.filter((f) => ['asked', 'not_seen'].includes(f.today.standing)).length
  return [d.gone ? `${Num(d.gone)} of them ${many(d.gone, 'is', 'are')} gone today.` : '', asked ? `We have asked for ${asked === d.pages - d.gone && d.gone ? `the other ${asked === 1 ? 'one' : num(asked)}` : `${num(asked)}${d.gone ? ' of the others' : ''}`}.` : ''].filter(Boolean).join(' ')
}

function Report({ d, now, wanted, part, refetch }: { d: SearchReport; now: PeopleSearchReport | undefined; wanted: string | null; part?: string; refetch: () => Promise<unknown> }) {
  const name = useDependentName()
  const you = name ?? 'you'
  const sites = [...d.nobody, ...d.others, ...d.noAnswerBy.flatMap((x) => x.sites), ...d.notReached]
  const findings = [...d.found, ...d.possible]
  const ids = (siteId: string | null) => (siteId ? (findings.find((f) => f.page.siteId === siteId)?.page.listingId ?? sites.find((s) => s.siteId === siteId)?.siteId ?? null) : null)
  const first = [ids(wanted), part === 'no-answer' ? d.noAnswerBy[0]?.sites[0]?.siteId : null, findings[0]?.page.listingId, sites[0]?.siteId].find((x) => !!x) ?? null
  const none = d.noAnswerBy.reduce((n, x) => n + x.sites.length, 0)
  const newest = now?.scan?.id === d.id
  const narrow = useAsks().data?.narrow ?? null
  const ran = d.finishedAt ? Math.max(1, Math.round((d.finishedAt - d.startedAt) / 60_000)) : null
  const noAnswer = none ? (
    <Section title={`${Num(none)} gave no answer`} note={`${you === 'you' ? 'You' : you} could still be listed there.`}>
      <View style={{ gap: 14 }}>
        {d.noAnswerBy.map((x) => (
          <SiteNames key={x.why} before={`${WHY[x.why]}:`} sites={x.sites} />
        ))}
      </View>
    </Section>
  ) : null
  return (
    <>
      <Stack.Screen options={{ title: 'The search' }} />
      <Screen
        deep
        title={said(d, you)}
        lead={[since(d), `We looked for ${listed(d.lookedFor.names)}${d.lookedFor.places.length ? ` in ${listed(d.lookedFor.places)}` : ''} on ${nf(d.sites)} ${many(d.sites, 'site')}. There are other sites we do not search.`, ran ? `It took ${ran} ${many(ran, 'minute')}.` : ''].filter(Boolean).join(' ')}
        first={first}
        proof={(id) => {
          const f = findings.find((x) => x.page.listingId === id)
          if (f)
            return (
              <>
                <Cap title={f.page.site}>{pageLine(f)}</Cap>
                <PageSheet page={f.page} you={name} />
                {f.to ? <Link label={f.today.standing === 'gone' ? 'Before and after' : 'What we did about it'} onPress={() => router.push(f.to as never)} style={{ marginTop: 12 }} /> : <Yourself siteId={f.page.siteId} site={f.page.site} now={now} />}
              </>
            )
          const s = sites.find((x) => x.siteId === id)
          return s ? <Asked s={s} now={now} /> : null
        }}
        onRefresh={refetch}
      >
        {d.status === 'running' ? (
          <Text tone="muted">
            {`${d.answered + d.noAnswer} of ${d.sites} sites are done.`}
            <Caret />
          </Text>
        ) : null}
        {part === 'no-answer' ? noAnswer : null}
        {d.found.length ? (
          <Section title={`${Num(d.found.length)} showed ${you}`}>
            <Statements>
              {d.found.map((f) => (
                <Statement key={f.page.listingId} id={f.page.listingId} title={f.page.site} struck={f.today.standing === 'gone'} says={`${f.page.site}. ${shows(f.page.shows, name)}${pageLine(f)}`} detail={`${pageLine(f)} ${shows(f.page.shows, name)}`.trim()} />
              ))}
            </Statements>
          </Section>
        ) : null}
        {d.possible.length ? (
          <Section title={`${Num(d.possible.length)} may show ${you}`} note="Somebody with the same name, and something that does not fit or that we do not know.">
            <Statements>
              {d.possible.map((f) => (
                <Statement key={f.page.listingId} id={f.page.listingId} title={f.page.site} detail={[f.page.name, f.page.age, f.page.places[0]].filter(Boolean).join(', ')} />
              ))}
            </Statements>
            {d.maybe && narrow ? <Text tone="muted">{narrow}</Text> : null}
            {d.maybe ? <Link label={`Tell us if it is ${name ?? 'you'}`} onPress={() => router.push('/help-us')} style={{ marginTop: -4 }} /> : null}
          </Section>
        ) : null}
        {d.nobody.length ? (
          <Section title={`${Num(d.nobody.length)} showed nobody who fits`} note="That is what they answered that day. It does not prove that they hold nothing.">
            <SiteNames sites={d.nobody} />
          </Section>
        ) : null}
        {d.others.length ? (
          <Section title={`${Num(d.others.length)} showed somebody else`} note="We kept nothing of what those pages said.">
            <SiteNames sites={d.others} />
          </Section>
        ) : null}
        {part === 'no-answer' ? null : noAnswer}
        {d.notReached.length ? (
          <Section title={`${Num(d.notReached.length)} ${many(d.notReached.length, 'was', 'were')} not reached`} note="Put off, or something they ask for was missing.">
            <SiteNames sites={d.notReached} />
          </Section>
        ) : null}
        {d.engines.length ? (
          <Section title="Search engines we asked" note="They saw the words below, and not that the search was for you.">
            <View style={{ gap: 8 }}>
              {d.engines.map((e, i) => (
                <Text key={i}>{`${e.name}: “${e.query}”, ${time(e.at)}.`}</Text>
              ))}
            </View>
          </Section>
        ) : null}
        {d.status === 'running' ? null : (
          <View style={{ gap: 4 }}>
            <SaveFile kind="search" id={d.id} />
            {newest ? <Again /> : null}
          </View>
        )}
      </Screen>
    </>
  )
}

const SHOWS = { age: 'age', place: 'town', phone: 'phone number', family: 'family' } as const
const shows = (xs: readonly (keyof typeof SHOWS)[], name: string | null): string => (xs.length ? `It showed ${name ? `${name}’s` : 'your'} ${listed(xs.map((x) => SHOWS[x]))}. ` : '')

/** Names in a paragraph, each opening what that site answered. */
function SiteNames({ before, sites }: { before?: string; sites: readonly SearchSite[] }) {
  const { c } = useTheme()
  const laid = useLaid()
  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 }}>
        {before ? <Text tone="muted" style={{ lineHeight: 30 }}>{before}</Text> : null}
        {sites.map((s, i) => {
          const on = laid.open === s.siteId
          return (
            <Pressable key={s.siteId} role="button" aria-expanded={on} accessibilityLabel={`${s.name}. What it answered`} onPress={() => laid.lay(on && laid.toInk === null ? null : s.siteId)} hitSlop={{ top: 6, bottom: 6 }}>
              {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
                <Text style={{ lineHeight: 30 }}>
                  <Text style={[{ lineHeight: 30, fontWeight: on ? '500' : '400' }, underline(c, pressed || !!hovered || on)]}>{s.name}</Text>
                  {i < sites.length - 1 ? ',' : '.'}
                </Text>
              )}
            </Pressable>
          )
        })}
      </View>
      {sites.map((s) => (
        <UnderRow key={s.siteId} id={s.siteId} />
      ))}
    </View>
  )
}
