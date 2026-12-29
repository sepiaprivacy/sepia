import type { ReactNode } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { useAuthorization, useSearchReport, useUpdate } from '../api'
import type { PageBrief, PeopleSearchListing } from '@sepia/contracts'
import { DocumentText } from '../components/Sheet'
import { Text } from '../components/Text'
import { Link } from '../components/ui'
import { NewsProof, proofSaid } from '../frame/NewsProof'
import { Asked } from '../frame/Asked'
import { PageSheet, TextSheet } from '../frame/sheets'
import { MessageView } from '../updates/blocks'
import { needsAuthorization } from '../lib/config'
import { many, num, onDay } from '../lib/say'
import type { HomeView } from './useHome'

/** One line over a sheet, with a way on inside it. */
function Caption({ children, link }: { children: string; link?: { label: string; onPress: () => void } }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text>{children}</Text>
      {link ? <Link label={link.label} onPress={link.onPress} style={{ marginTop: -8 }} /> : null}
    </View>
  )
}

/** The strongest page a search found, as a brief for the sheet. */
export function strongest(home: HomeView, which: (l: PeopleSearchListing) => boolean = (l) => l.verdict === 'match' && l.status !== 'rejected' && l.status !== 'removed'): PageBrief | null {
  const all = (home.facts.search?.sites ?? []).flatMap((s) => s.listings.filter(which).map((l) => ({ s, l })))
  const [best] = all.sort((a, b) => Number(!!b.l.screenshotUrl) - Number(!!a.l.screenshotUrl) || b.l.locations.length + b.l.relatives.length - a.l.locations.length - a.l.relatives.length)
  if (!best) return null
  const { s, l } = best
  return { listingId: l.id, siteId: s.siteId, site: s.name, domain: s.domain, url: l.listingUrl, name: l.name, age: l.age, places: l.locations, relatives: l.relatives, shows: [], picture: l.screenshotUrl, shownBy: l.shownBy ?? null, facts: [], why: [], firstSeenAt: l.firstSeenAt, lastSeenAt: l.lastSeenAt }
}

/** A site that answered and had nobody, with its own words. */
function useNobody(scan: string) {
  const r = useSearchReport(scan).data
  return r?.nobody.find((s) => s.attempts.some((a) => a.answer && a.outcome === 'none')) ?? null
}

/** The last message that was sent to an address our email does not reach: they may not have read it. */
function LastEmail({ id, at }: { id: string; at: number }) {
  const m = useUpdate(id).data?.message
  return (
    <>
      <Caption link={{ label: 'Every message we wrote you', onPress: () => router.push('/messages') }}>{`We emailed you this ${onDay(at)}. It may not have reached you.`}</Caption>
      {m ? (
        <TextSheet label="The email">
          <View style={{ gap: 18 }}>
            <Text variant="title" role={undefined} style={{ fontSize: 28, lineHeight: 32 }}>
              {m.headline.join(' ')}
            </Text>
            <MessageView message={m} />
          </View>
        </TextSheet>
      ) : null}
    </>
  )
}

/** What lies on Home's ink: the proof that belongs to its sentence, else the newest there is. */
export function useHomeInk(home: HomeView, several = false): ReactNode {
  const { state } = home.said
  const { facts, proof } = home
  const doc = useAuthorization(state === 'unsigned' || state === 'withdrawn')
  const bounced = home.asks.one?.kind === 'email_bounced' && !facts.name ? home.lastEmail : null
  const nobody = useNobody(state === 'nothing' ? (facts.search?.scan?.id ?? '') : '')
  if ((state === 'unsigned' || state === 'withdrawn') && needsAuthorization && doc.data?.text)
    return (
      <>
        <Caption>This is the page you sign. It says what we may do, and what we may not.</Caption>
        <TextSheet label="The page you sign">
          <DocumentText text={doc.data.text} />
        </TextSheet>
      </>
    )
  // Nothing has come of the work yet: then the page it is about.
  if (state === 'searching' || state === 'free' || state === 'unsigned' || state === 'audit_only' || !proof.length) {
    const page = facts.search?.scan ? strongest(home) : null
    return page ? (
      <>
        <Caption link={{ label: 'See it all', onPress: () => router.push({ pathname: '/search/[id]', params: { id: facts.search!.scan!.id } }) }}>{`${page.site} shows this to anyone who types ${facts.name ? `${facts.name}’s` : 'your'} name.`}</Caption>
        <PageSheet page={page} />
      </>
    ) : null
  }
  if (state === 'back') {
    const page = strongest(home, (l) => l.returnedAt != null && l.status !== 'removed' && l.status !== 'rejected')
    if (page)
      return (
        <>
          <Caption link={{ label: 'What happened there', onPress: () => router.push({ pathname: '/removal/[listingId]', params: { listingId: page.listingId } }) }}>{`${page.site} shows this again.`}</Caption>
          <PageSheet page={page} />
        </>
      )
  }
  if (state === 'nothing') {
    if (!nobody) return null
    return (
      <>
        <Caption>{`This is what ${nobody.name} answered.`}</Caption>
        <Asked s={nobody} bare />
      </>
    )
  }
  if (bounced) return <LastEmail id={bounced.id} at={bounced.at} />
  if (state === 'trouble' && facts.trouble?.what === 'forms') {
    const waits = home.names.find((g) => g.id === 'next')?.names ?? []
    if (waits.length)
      return (
        <>
          <Caption>These wait, and go out by themselves when the forms work again.</Caption>
          <TextSheet>
            <View role="list" style={{ gap: 8 }}>
              {waits.map((n) => (
                <Text key={n.siteId} role="listitem">
                  {n.name}
                </Text>
              ))}
              {facts.trouble.waiting > waits.length ? <Text tone="muted">{`and ${num(facts.trouble.waiting - waits.length)} more ${many(facts.trouble.waiting - waits.length, 'form')}`}</Text> : null}
            </View>
          </TextSheet>
        </>
      )
  }
  // Once everything is gone, that is what there is to see.
  const newest = (state === 'all_gone' ? proof.find((p) => p.kind === 'page' && p.said === 'checked') : undefined) ?? proof[0]
  if (!newest) return null
  // Edges behind the sheet only when there is really more behind it.
  const more = proof.length > 2 ? 2 : proof.length > 1 ? 1 : 0
  return (
    <>
      <Caption link={state === 'paused' || state === 'stopped' ? undefined : { label: 'See all that is new', onPress: () => router.push('/whats-new') }}>{`${several ? (facts.name ? `About ${facts.name}. ` : 'About you. ') : ''}${proofSaid(newest, facts.name)}`}</Caption>
      <NewsProof proof={newest} name={facts.name} more={state === 'paused' || state === 'stopped' ? 0 : more} brief />
    </>
  )
}
