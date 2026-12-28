import { useState } from 'react'
import { Pressable, View } from 'react-native'
import type { ListingShownBy } from '@sepia/contracts'
import { useOpenLink } from '../components/Linked'
import { CheckProof, hashLine, Searches, Shot, Technical } from '../components/SiteProof'
import { Text } from '../components/Text'
import { Actions, Facts } from '../components/ui'
import { dayOf, GROUPS, groupTitle, picture, reasonsSaid, SHOTS_NOTE, story, whoIsIt, type About, type Ask, type Row } from '../lib/case'
import { stamp } from '../lib/format'
import { hasProof, sinceThen } from '../lib/search-proof'
import { MAYBES_FIRST } from '../lib/words'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { ListingAnswer, MoreDetails, Printed, Who, yesLeadsTo } from './Ask'
import { Chevron, Link, Part, Subheading } from './parts'

/** Each listing as one line, under what a person wants to know about it. Those that are gone come last and quieter. */
export function Listings({ rows, about, waiting, onAsk }: { rows: readonly Row[]; about: About; /** What a listing waits for, where that is not on top of the page already. */ waiting: (r: Row) => Ask | null; onAsk: (id: string) => void }) {
  const [all, setAll] = useState(false)
  const maybes = rows.filter((r) => r.stand.place === 'maybe')
  const folded = all ? [] : maybes.slice(MAYBES_FIRST)
  const line = (r: Row, i: number, of: readonly Row[]) => <Line key={r.listing.id} r={r} about={about} first={i === 0} twice={of.filter((x) => x.site.siteId === r.site.siteId).length > 1} ask={waiting(r)} onAsk={onAsk} />
  return (
    <>
      {GROUPS.map((place) => {
        const group = rows.filter((r) => r.stand.place === place)
        return group.length ? (
          <Part key={place} title={groupTitle(place, about.name)}>
            <View>{group.filter((r) => !folded.includes(r)).map(line)}</View>
            {place === 'maybe' && folded.length ? <Link label={`Show ${folded.length} more that may be ${about.name ?? 'you'}`} onPress={() => setAll(true)} /> : null}
          </Part>
        ) : null
      })}
    </>
  )
}

function Line({ r, about, first, twice, ask, onAsk }: { r: Row; about: About; first: boolean; /** The site has another listing here, so its name does not say which one this is. */ twice: boolean; ask: Ask | null; onAsk: (id: string) => void }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const [open, setOpen] = useState(false)
  const { site, listing, stand } = r
  const quiet = stand.place === 'gone'
  const which = twice || stand.place === 'maybe' ? whoIsIt(listing) : null
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
      <Pressable role="button" aria-expanded={open} accessibilityLabel={[site.name, quiet && 'Gone', which, stand.text].filter(Boolean).join('. ').replace('..', '.')} onPress={() => setOpen(!open)} style={{ paddingTop: quiet ? space.md : space.lg, paddingBottom: ask ? space.xs : quiet ? space.md : space.lg, marginTop: first ? -space.sm : 0 }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={{ flexDirection: 'row', gap: space.lg }}>
            <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column', columnGap: space.xl, rowGap: 2 }}>
              <Text variant={quiet ? 'body' : 'bodyStrong'} style={[{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }, wide ? { width: 240 } : null]}>
                {site.name}
              </Text>
              <View style={{ flex: wide ? 1 : undefined, maxWidth: 580 }}>
                <Text tone={stand.bad ? 'danger' : quiet ? 'muted' : 'ink'}>{stand.text}</Text>
                {which ? <Text tone="muted">{which}</Text> : null}
              </View>
            </View>
            <Chevron open={open} hot={pressed || !!hovered} />
          </View>
        )}
      </Pressable>
      {ask ? <Link label={ask.kind === 'detail' ? `Add ${ask.detail === 'birthYear' ? 'birth year' : 'date of birth'}` : listing.needs === 'site' ? 'Send the form' : 'See what to do'} says={`${ask.kind === 'detail' ? 'Add the detail for' : 'See what to do for'} ${site.name}`} onPress={() => onAsk(ask.id)} style={{ marginLeft: wide ? 240 + space.xl : 0, marginBottom: space.sm }} /> : null}
      {open ? <Story r={r} about={about} asked={!!ask} /> : null}
    </View>
  )
}

/** What happened to one listing, with the picture that says most. All other proof is one press away. */
function Story({ r: { site, listing: l, stand }, about, asked }: { r: Row; about: About; /** What it waits for is offered on its line. */ asked: boolean }) {
  const { wide, large } = useLayout()
  const openLink = useOpenLink()
  const [adding, setAdding] = useState(false)
  const [proof, setProof] = useState(false)
  const shot = picture(l, site, about.now)
  const since = sinceThen(site)
  // A step Sepia cannot take, or takes only later: the site's own page is one press away.
  const yourself = stand.place !== 'gone' && !asked && site.optOutUrl && /^https:/.test(site.optOutUrl) && (l.status === 'failed' || (l.status === 'manual' && l.needs !== 'pick') || l.status === 'id_refused' || (about.auditOnly && l.status === 'confirmed'))
  return (
    <View style={{ paddingTop: space.xs, paddingBottom: space.xl, gap: space.lg }}>
      <View style={{ flexDirection: wide ? 'row' : 'column', columnGap: space.xxl, rowGap: space.lg }}>
        <View style={{ flex: wide ? 1 : undefined, gap: space.xl }}>
          <View style={{ gap: space.sm }}>
            <Who listing={l} />
            <Printed listing={l} />
            {l.status === 'found' && !l.facts?.length && l.reasons.length ? <Text tone="muted">{reasonsSaid(l.reasons)}</Text> : null}
          </View>
          <View role="list" style={{ gap: space.sm }}>
            {story(l, site, about).map((e, i) => (
              <View key={i} role="listitem" style={{ flexDirection: large ? 'column' : 'row', columnGap: space.lg }}>
                <Text tone="muted" style={large ? undefined : { width: 88 }}>
                  {e.at ? dayOf(e.at, about.now).replace(/^./, (x) => x.toUpperCase()) : ''}
                </Text>
                <Text tone={e.ahead ? 'muted' : 'ink'} style={large ? undefined : { flex: 1 }}>
                  {e.say}
                </Text>
              </View>
            ))}
          </View>
          {l.status === 'found' ? (
            <View style={{ gap: space.sm }}>
              <ListingAnswer listing={l} />
              <Text variant="callout" tone="muted">
                {yesLeadsTo(about)}
              </Text>
            </View>
          ) : null}
          {since ? <Text tone="muted">{since}</Text> : null}
          <Actions>
            {/* A page that is gone has nothing to open; its address is with the proof. */}
            {stand.place === 'gone' ? null : <Link role="link" label="Open the page" says={`Open this listing on ${site.name}`} onPress={() => void openLink(l.listingUrl)} style={{ marginRight: space.md }} />}
            {yourself ? <Link role="link" label={`Ask ${site.name} yourself`} onPress={() => void openLink(site.optOutUrl!)} /> : null}
            <Link label="See the proof" says={`See the proof about this listing on ${site.name}`} expanded={proof} onPress={() => setProof(!proof)} style={{ marginRight: space.md }} />
            {l.needs === 'pick' && l.status === 'manual' && !adding ? <Link label="Add details that tell them apart" onPress={() => setAdding(true)} /> : null}
          </Actions>
          {adding ? <MoreDetails onClose={() => setAdding(false)} /> : null}
        </View>
        <View style={{ flex: wide ? 1 : undefined }}>{shot ? <Shot path={shot.path} label={`${shot.caption} ${site.name}, ${whoIsIt(l)}`} caption={shot.caption} /> : <Text tone="muted">{SHOTS_NOTE}</Text>}</View>
      </View>
      {proof ? <Proof r={{ site, listing: l, stand }} shown={shot?.of ?? null} /> : null}
    </View>
  )
}

/** Everything kept about one listing: what was seen, sent and checked, with the addresses, the site's own words and the pictures. */
function Proof({ r: { site, listing: l }, shown }: { r: Row; /** The picture that is on the page already. */ shown: string | null }) {
  const { c } = useTheme()
  const part = (title: string, children: React.ReactNode) => (
    <View style={{ gap: space.sm }}>
      <Subheading>{title}</Subheading>
      {children}
    </View>
  )
  const o = l.optOut
  return (
    <View style={{ gap: space.xl, paddingLeft: space.lg, borderLeftWidth: 1, borderLeftColor: c.lineStrong, maxWidth: 660 }}>
      {part(
        'The listing',
        <>
          <Facts quiet items={[{ k: 'Address', v: <Text variant="caption" selectable>{l.listingUrl}</Text> }, { k: 'First seen', v: stamp(l.firstSeenAt) }, ...(l.lastSeenAt !== l.firstSeenAt ? [{ k: 'Last seen', v: stamp(l.lastSeenAt) }] : [])]} />
          {l.screenshotUrl && shown !== 'listing' ? <Shot path={l.screenshotUrl} label={`Screenshot of the listing on ${site.name} as it was found`} /> : null}
        </>,
      )}
      {l.shownBy ? part(`What ${l.shownBy.engine} showed`, <EngineProof shown={l.shownBy} picture={shown !== 'engine'} />) : null}
      {o
        ? part(
            o.dryRun ? 'The removal, planned and not sent' : o.outcome === 'submitted' ? 'The removal' : 'The try to remove it',
            <>
              <Facts quiet items={[{ k: 'Time', v: stamp(o.at) }, ...(o.notes ? [{ k: 'What we did', v: o.notes }] : [])]} />
              {o.screenshotUrl && shown !== 'sent' ? <Shot path={o.screenshotUrl} label={`Screenshot of ${site.name} after the opt-out`} /> : null}
            </>,
          )
        : null}
      {l.check ? part('Our check of the page', <CheckProof check={l.check} siteName={site.name} picture={shown !== 'check'} />) : null}
      {hasProof(site) ? part(`Our searches of ${site.name}`, <Searches site={site} />) : null}
    </View>
  )
}

/** What a search engine showed about a listing: proof of that, and of nothing else. */
function EngineProof({ shown: s, picture: withPicture }: { shown: ListingShownBy; picture: boolean }) {
  const hash = (v: string) => (
    <Text variant="caption" mono tone="muted" selectable>
      {v}
    </Text>
  )
  return (
    <>
      <Facts
        quiet
        items={[
          { k: 'Searched for', v: s.query },
          { k: 'Time', v: stamp(s.at) },
          ...(s.title ? [{ k: 'Title', v: s.title }] : []),
          ...(s.snippet ? [{ k: 'Text', v: s.snippet }] : []),
          { k: 'It proves', v: `That ${s.engine} showed this then. Not that the page is about you, and not that it is still up.` },
        ]}
      />
      <Technical about={`what ${s.engine} showed`} items={[...(s.textSha256 ? [{ k: 'Text sha256', v: hash(s.textSha256) }] : []), ...hashLine(s.screenshotSha256)]} />
      {s.screenshotUrl && withPicture ? <Shot path={s.screenshotUrl} label={`Screenshot of the result ${s.engine} showed`} /> : null}
    </>
  )
}
