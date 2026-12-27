import { useState } from 'react'
import { View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LISTING_ANSWERS, type ListingNeeds, type ListingStatus } from '@sepia/contracts'
import { api, queryKeys, useAuditOnly, usePeopleSearch, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow } from '../src/api'
import { MOCK_SCREENSHOT } from '../src/api/mock'
import { useBilling } from '../src/billing/useBilling'
import { useStanding } from '../src/billing/useStanding'
import { ApiImage } from '../src/components/ApiImage'
import { Answered } from '../src/components/dashboard'
import { LinkRow, useOpenLink } from '../src/components/Linked'
import { config } from '../src/lib/config'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { InformationLink } from '../src/components/Disclosure'
import { Actions, Button, Chip, ErrorState, Loading, Meta, Notice, Section, SectionTitle } from '../src/components/ui'
import { DetailsForm } from '../src/profile/DetailsForm'
import { haptics } from '../src/lib/haptics'
import { NATIVE } from '../src/lib/platform'
import { outbox, Undone, useOutbox } from '../src/lib/undo'
import { relative, shortDate } from '../src/lib/format'
import { AUDIT_ONLY_NOTE, auditConfirmedNote, foldListings, listingBadge, listingsNote, optionLabel, optOutNext, siteGone, tooManyMaybes } from '../src/lib/words'
import { useDependentName } from '../src/profile/ProfileProvider'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'
import { radius, space } from '../src/theme/tokens'

const MOCK_IMAGE = require('../assets/mock/form-confirmation.png')

const SITE_STATUS: Record<PeopleSearchSiteRow['status'], { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  found: { label: 'Found', tone: 'bad' },
  possible: { label: 'Possibly you', tone: 'warn' },
  // Not green: finding nothing does not prove there is nothing.
  not_found: { label: 'Not found', tone: 'neutral' },
  error: { label: 'Search failed', tone: 'neutral' },
  pending: { label: 'Not searched yet', tone: 'neutral' },
  skipped: { label: 'Not searched', tone: 'neutral' },
}

const LISTING_STATUS: Record<Exclude<ListingStatus, 'confirmed' | 'reappeared'>, string> = {
  found: 'Waiting for your answer',
  rejected: 'Not you',
  // "Removed" is only said once the listing's own page was read and no longer shows the person (status removed).
  submitted: 'Opt-out sent: checking that it is gone',
  awaiting_email: 'Waiting for the site’s confirmation email',
  opted_out: 'The site confirmed the request: checking that it is gone',
  removed: 'Gone: its page no longer shows you',
  manual: 'Waiting',
  failed: 'The opt-out did not go through. It is on our list to fix',
  id_refused: 'The site wanted an ID document. Sepia refused',
}

/** Why a listing waits (status manual). */
const NEEDS_NOTE: Record<ListingNeeds, string> = {
  phone: 'needs a phone call, which Sepia can’t make yet',
  account: 'needs an account, which Sepia can’t create yet',
  birthYear: 'the site won’t remove it without your birth year',
  birthDate: 'the site won’t remove it without your date of birth',
  pick: 'Sepia could not confirm which record on the site is yours, and it will not guess',
}

type AddDetail = 'birthYear' | 'birthDate'
/** The details form, open: on the detail a site requires, or on all of them ('any'). */
type Adding = AddDetail | 'any'
const isAddDetail = (v: unknown): v is AddDetail => v === 'birthYear' || v === 'birthDate'

const DRY_RUN_NOTE = 'Test mode: your agent searches and takes screenshots, but never submits anything to these sites.'

/** The free audit's people-search report: per site, found / possibly / not found, with screenshots and links. */
export default function PeopleSearchScreen() {
  const params = useLocalSearchParams<{ add?: string }>()
  const [adding, setAdding] = useState<Adding | null>(isAddDetail(params.add) ? params.add : null)
  const q = usePeopleSearch()
  const qc = useQueryClient()
  const { wide } = useLayout()
  const scan = useMutation({
    mutationFn: () => api.startScan(),
    onSuccess: (r) => {
      haptics.success()
      qc.setQueryData(queryKeys.peopleSearch, r)
    },
  })
  const d = q.data
  const billing = useBilling()
  const standing = useStanding()
  const noPlan = standing.noPlan
  const auditOnly = useAuditOnly()
  const hints = useQuery({ queryKey: queryKeys.hints, queryFn: () => api.searchHints() })
  const running = d?.scan?.status === 'running'
  const found = d?.sites.filter((s) => s.status === 'found' || s.status === 'possible') ?? []
  const clean = d?.sites.filter((s) => s.status === 'not_found' && !siteGone(s)) ?? []
  // All listings found on the site are proven gone: shown apart, with the proof, and not under "where you are listed".
  const goneSites = d?.sites.filter(siteGone) ?? []
  const name = useDependentName()
  const other = d?.sites.filter((s) => (s.status === 'error' || s.status === 'pending' || s.status === 'skipped') && !siteGone(s)) ?? []
  // "Sent" is not "gone": an opt-out counts as gone only once a later scan no longer finds the listing.
  const listings = d?.sites.flatMap((s) => s.listings) ?? []
  const sent = listings.filter((l) => l.status === 'submitted' || l.status === 'awaiting_email' || l.status === 'opted_out').length
  const gone = listings.filter((l) => l.status === 'removed').length

  // Many people with the name: say what would narrow it, before the long list.
  const crowd = d && !running ? tooManyMaybes(d, hints.data, name) : null
  const you = name ?? 'you'
  const lastScan = !d
    ? ''
    : running
      ? `Searching… ${d.scan!.sitesSearched} of ${d.scan!.sitesTotal} sites.`
      : d.scan
        ? `Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt)}: ${d.scan.sitesTotal} site${d.scan.sitesTotal === 1 ? '' : 's'}${d.scan.trigger === 'audit' ? ' (the ones Sepia can search with plain code)' : ''}.${d.nextScanAt ? ` The next one is ${shortDate(d.nextScanAt)}.` : ''}`
        : ''

  return (
    <>
      <Stack.Screen options={{ title: 'People-search scan' }} />
      {q.isPending ? (
        <Loading label="Loading your scan" />
      ) : (
        <Screen onRefresh={() => q.refetch()} width="column" topInset={false} title="People-search scan" subtitle={`Sites that publish people’s names, addresses and relatives, searched for ${you}.`}>
          {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              {noPlan ? (
                <Notice action={billing.shut ? undefined : <Button label={billing.byCode ? 'Use a code' : 'See plans'} size="sm" variant="secondary" onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />}>
                  This is the free audit: Sepia searches and shows what it finds. It does not ask a site to remove anything without a plan.
                </Notice>
              ) : null}
              {adding ? <Details focus={adding} onClose={() => setAdding(null)} /> : null}
              <Section title={d.scan ? 'What it found' : 'Not scanned yet'} note={d.scan ? lastScan : undefined}>
                {d.scan ? (
                  <View>
                    <Count label="Found" value={d.totals.found} first />
                    <Count label={`Possibly ${you}`} value={d.totals.possible} />
                    <Count label="Not found" value={d.totals.notFound} />
                    <Count label="Listings sent, checking" value={d.totals.checking ?? sent} />
                    <Count label="Listings checked gone" value={d.totals.removed ?? gone} />
                  </View>
                ) : null}
                {auditOnly || d.mode !== 'auto' ? (
                  <Text variant="callout" tone="muted">
                    {auditOnly ? AUDIT_ONLY_NOTE : d.mode === 'dry_run' ? DRY_RUN_NOTE : listingsNote(standing, name)}
                  </Text>
                ) : null}
                <Button label={running ? 'Scanning…' : 'Scan now'} variant={d.scan ? 'secondary' : 'primary'} loading={scan.isPending} disabled={running} onPress={() => scan.mutate()} style={{ alignSelf: 'flex-start' }} />
                {scan.error ? (
                  <Text variant="caption" tone="danger" role="alert">
                    {scan.error instanceof Error ? scan.error.message : 'Could not start a scan.'}
                  </Text>
                ) : null}
              </Section>

              {crowd && !adding ? <Notice action={<Button label="Add details" size="sm" onPress={() => setAdding('any')} style={{ alignSelf: 'flex-start' }} />}>{crowd}</Notice> : null}

              {found.length ? (
                <View>
                  <SectionTitle title={name ? `Where ${name} is listed` : 'Where you are listed'} note="Each site, with a screenshot of up to 3 listings as we found them." />
                  {found.map((s) => (
                    <Site key={s.siteId} site={s} onAdd={setAdding} />
                  ))}
                </View>
              ) : null}

              {goneSites.length ? (
                <View>
                  <SectionTitle title="Gone" note="Asked to remove it, and its page no longer shows the listing. Later scans look again, in turns." />
                  {goneSites.map((s) => (
                    <Site key={s.siteId} site={s} onAdd={setAdding} />
                  ))}
                </View>
              ) : null}

              {clean.length ? (
                <Section title="Not found" note={clean.every((s) => s.note) ? undefined : name ? `No listing we could read is clearly ${name}. ${name} may still be listed.` : 'No listing we could read is clearly you. You may still be listed.'}>
                  <SiteLines sites={clean} />
                </Section>
              ) : null}

              {other.length ? (
                <Section title={d.scan ? 'Not searched' : 'Sites it searches'} note={d.scan ? 'Sites that could not be read this time, are not part of this scan, or need an account to search.' : undefined}>
                  <SiteLines sites={other} />
                </Section>
              ) : null}

              {adding ? null : <Details focus={null} />}
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}

function Count({ label, value, first }: { label: string; value: number; first?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.lg, paddingVertical: 10, borderTopWidth: first ? 0 : 1, borderTopColor: c.line, marginTop: first ? -10 : 0 }}>
      <Text variant="micro" tone={value ? 'ink' : 'muted'} style={{ flexShrink: 1, lineHeight: 19 }}>
        {label}
      </Text>
      <Text variant="mono" tone={value ? 'ink' : 'muted'}>
        {value}
      </Text>
    </View>
  )
}

/** Sites with nothing to show but their result. */
function SiteLines({ sites }: { sites: PeopleSearchSiteRow[] }) {
  // Sites with the same note stand under it together, so it is said once.
  const notes = [...new Set(sites.map((s) => s.note || ''))]
  return (
    <View style={{ gap: space.xl }}>
      {notes.map((note) => (
        <View key={note} style={{ gap: space.xs }}>
          {note ? (
            <Text variant="caption" tone="muted">
              {sites.filter((s) => s.note === note).length > 1 ? note.replace(/^This site cannot/, 'These sites cannot').replace('so it is not', 'so they are not') : note}
            </Text>
          ) : null}
          {sites
            .filter((s) => (s.note || '') === note)
            .map((s, i, all) => (
              <SiteLine key={s.siteId} site={s} last={i === all.length - 1} />
            ))}
        </View>
      ))}
    </View>
  )
}

function SiteLine({ site, last }: { site: PeopleSearchSiteRow; last: boolean }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const st = SITE_STATUS[site.status]
  return (
    <View style={{ paddingVertical: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, gap: space.sm }}>
      <View style={{ flexDirection: wide ? 'row' : 'column', justifyContent: 'space-between', columnGap: space.lg, rowGap: 2 }}>
        <Text variant="callout" style={{ flexShrink: 1 }}>
          {site.name}
          <Text variant="caption" tone="muted">
            {'  '}
            {[site.domain !== site.name && site.domain, site.searchedAt && shortDate(site.searchedAt)].filter(Boolean).join(' · ')}
          </Text>
        </Text>
        {site.status === 'pending' ? null : (
          <View style={{ paddingTop: 3 }}>
            <Chip label={st.label} tone={st.tone} />
          </View>
        )}
      </View>
      {site.resultsScreenshotUrl ? <Results site={site} /> : null}
    </View>
  )
}

/** A screenshot kept as proof, served by the API behind the session. */
function Shot({ path, label }: { path: string; label: string }) {
  const { c } = useTheme()
  return (
    <View style={{ borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
      <ApiImage path={path} fallback={path === MOCK_SCREENSHOT ? MOCK_IMAGE : undefined} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={label} />
    </View>
  )
}

/** One site that lists the person, and each listing on it. */
function Site({ site, onAdd }: { site: PeopleSearchSiteRow; onAdd: (d: AddDetail) => void }) {
  const { c } = useTheme()
  const name = useDependentName()
  const [open, setOpen] = useState(false)
  const { first, more } = foldListings(site.listings)
  const st = siteGone(site) ? { label: 'Gone', tone: 'good' as const } : site.status === 'possible' && name ? { ...SITE_STATUS.possible, label: `Possibly ${name}` } : SITE_STATUS[site.status]
  return (
    <View style={{ gap: space.lg, borderTopWidth: 1, borderTopColor: c.line, paddingVertical: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: space.lg, rowGap: space.xs, flexWrap: 'wrap' }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.md, flexShrink: 1, flexWrap: 'wrap' }}>
          <Text variant="headline">{site.name}</Text>
          {site.domain.toLowerCase() !== site.name.toLowerCase() ? <Meta items={[site.domain]} /> : null}
        </View>
        <Chip label={st.label} tone={st.tone} />
      </View>
      {[...first, ...(open ? more : [])].map((l) => (
        <Listing key={l.id} site={site} listing={l} onAdd={onAdd} />
      ))}
      {more.length ? <Button label={open ? 'Show fewer' : `Show ${more.length} more that may be ${name ?? 'you'}`} size="sm" variant="secondary" aria-expanded={open} onPress={() => setOpen(!open)} style={{ alignSelf: 'flex-start' }} /> : null}
      {site.resultsScreenshotUrl ? <Results site={site} /> : null}
    </View>
  )
}

/** The results page as the site showed it, on request. */
function Results({ site }: { site: PeopleSearchSiteRow }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="caption" role="button" aria-expanded={open} accessibilityLabel={`${open ? 'Hide' : 'See'} the results page we got from ${site.name}`} onPress={() => setOpen(!open)} style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: 13, marginVertical: -space.sm }} suppressHighlighting>
        {open ? 'Hide the results page' : 'See the results page we got'}
      </Text>
      {open ? <Shot path={site.resultsScreenshotUrl!} label={`Screenshot of ${site.name}'s results page for your search`} /> : null}
    </View>
  )
}

function Listing({ site, listing, onAdd }: { site: PeopleSearchSiteRow; listing: PeopleSearchListing; onAdd: (d: AddDetail) => void }) {
  const standing = useStanding()
  const { c } = useTheme()
  const { wide } = useLayout()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<boolean | null>(null)
  const openLink = useOpenLink()
  const name = useDependentName()
  const badge = listingBadge(listing, name)
  const auditOnly = useAuditOnly()
  const answer = useMutation({
    mutationFn: (isMe: boolean) => outbox.hold(`listing-${listing.id}`, isMe ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no, () => api.confirmListing(listing.id, isMe)),
    onMutate: (isMe) => setPicked(isMe),
    onSuccess: (r) => {
      haptics.success()
      qc.setQueryData(queryKeys.peopleSearch, r)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      // The household's own lines count the same questions.
      void qc.invalidateQueries({ queryKey: queryKeys.household })
      void qc.invalidateQueries({ queryKey: queryKeys.progress })
    },
    onError: () => setPicked(null),
  })
  const shot = listing.screenshotUrl
  const held = useOutbox().answers.get(`listing-${listing.id}`)
  return (
    <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.xl }}>
      <View style={{ flex: wide ? 1 : undefined, gap: space.md }}>
        <View style={{ gap: 2 }}>
          <Text variant="bodyStrong">
            {listing.name}
            {listing.age ? `, ${listing.age}` : ''}
          </Text>
          {listing.locations.length ? (
            <Text variant="callout" tone="muted">
              {listing.locations.slice(0, 4).join(' · ')}
            </Text>
          ) : null}
          {listing.relatives.length ? (
            <Text variant="callout" tone="muted">
              Relatives listed: {listing.relatives.slice(0, 4).join(', ')}
            </Text>
          ) : null}
        </View>
        {/* Why it may be them, while that is still the question. */}
        <Text variant="caption" tone="muted">
          {badge.label}.{badge.guess ? ` ${listing.reasons.join(' ')}` : ''}
        </Text>
        <Text variant="caption" tone="brand" role="link" accessibilityLabel={`Open this listing on ${site.name}`} numberOfLines={1} onPress={() => void openLink(listing.listingUrl)} style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', maxWidth: '100%', paddingVertical: 13, marginVertical: -space.sm }}>
          {listing.listingUrl.replace(/^https:\/\/(www\.)?/, '')}
        </Text>
        {NATIVE && held !== undefined ? null : (
        <Text variant="callout">
          {auditOnly && listing.status === 'confirmed' ? auditConfirmedNote(site) : `${listing.status === 'confirmed' || listing.status === 'reappeared' ? optOutNext(listing.status, standing) : LISTING_STATUS[listing.status]}${listing.status === 'manual' && listing.needs ? `: ${NEEDS_NOTE[listing.needs]}` : ''}.`}
        </Text>
        )}
        {listing.status === 'manual' && isAddDetail(listing.needs) ? (
          <Button label={listing.needs === 'birthYear' ? 'Add your birth year' : 'Add your date of birth'} size="sm" onPress={() => onAdd(listing.needs as AddDetail)} style={{ alignSelf: 'flex-start' }} />
        ) : null}
        {listing.optOut ? (
          <View style={{ gap: space.sm }}>
            <Text variant="micro" tone="muted">
              {listing.optOut.dryRun ? 'Planned, not sent' : listing.optOut.outcome === 'submitted' ? 'Opt-out sent' : 'Opt-out tried'} {relative(listing.optOut.at)}
            </Text>
            <Text variant="caption" tone="muted">
              {listing.optOut.notes}
            </Text>
            {listing.optOut.screenshotUrl ? <Shot path={listing.optOut.screenshotUrl} label={`Screenshot of ${site.name} after the opt-out was sent`} /> : null}
          </View>
        ) : null}
        {/* A step Sepia cannot take (a phone call, an account): the site's own page, one tap away. */}
        {(listing.status === 'manual' && !isAddDetail(listing.needs)) || listing.status === 'failed' || (auditOnly && listing.status === 'confirmed') ? (
          site.optOutUrl && /^https:/.test(site.optOutUrl) ? (
            <LinkRow label={`Open ${site.name}'s opt-out page`} url={site.optOutUrl} />
          ) : null
        ) : null}
        {NATIVE && held !== undefined ? <Answered id={`listing-${listing.id}`} answer={held} /> : null}
        {listing.status === 'found' && !(NATIVE && held !== undefined) ? (
          <Actions>
            <Button label={optionLabel(LISTING_ANSWERS.yes, name)} size="sm" loading={answer.isPending && picked === true} disabled={answer.isPending} onPress={() => answer.mutate(true)} />
            <Button label={optionLabel(LISTING_ANSWERS.no, name)} size="sm" variant="secondary" loading={answer.isPending && picked === false} disabled={answer.isPending} onPress={() => answer.mutate(false)} />
          </Actions>
        ) : null}
        {answer.error && !(answer.error instanceof Undone) ? (
          <Text variant="caption" tone="danger" role="alert">
            {answer.error instanceof Error ? answer.error.message : 'Could not send your answer.'}
          </Text>
        ) : null}
      </View>
      {shot ? (
        <View style={{ flex: wide ? 1 : undefined, alignSelf: wide ? 'flex-start' : undefined, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
          <ApiImage path={shot} fallback={shot === MOCK_SCREENSHOT ? MOCK_IMAGE : undefined} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={`Screenshot of the listing on ${site.name} as it was found`} />
        </View>
      ) : null}
    </View>
  )
}

/**
 * Optional details that make matching sharper, and the birth details a few sites' opt-outs require. Each field says
 * what it is used for and who receives it (the field registry). Opens on its own when a task asked for a detail.
 */
function Details({ focus, onClose }: { focus: Adding | null; onClose?: () => void }) {
  const [open, setOpen] = useState(!!focus)
  const [shownFor, setShownFor] = useState(focus)
  if (focus !== shownFor) {
    setShownFor(focus)
    if (focus) setOpen(true)
  }
  return (
    <Section
      title={isAddDetail(focus) ? 'Add what the site requires' : 'Help your agent recognize you'}
      note={open ? 'All optional. Under each one: what it is for and who receives it.' : 'A birth year, places you lived and relatives’ names tell you apart from people with the same name, so it asks you less. Each one says who gets it.'}
    >
      {open ? (
        <>
          <DetailsForm key={focus ?? 'all'} focus={isAddDetail(focus) ? focus : undefined} onDone={() => (onClose ? onClose() : setOpen(false))} />
          <InformationLink />
        </>
      ) : (
        <Button label="Add details" variant="secondary" onPress={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} />
      )}
    </Section>
  )
}
