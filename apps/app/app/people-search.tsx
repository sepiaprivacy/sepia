import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LISTING_ANSWERS, type ListingNeeds, type ListingStatus } from '@sepia/contracts'
import { api, queryKeys, useAuditOnly, usePeopleSearch, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow } from '../src/api'
import { MOCK_SCREENSHOT } from '../src/api/mock'
import { useBilling } from '../src/billing/useBilling'
import { ApiImage } from '../src/components/ApiImage'
import { LinkRow, useOpenLink } from '../src/components/Linked'
import { config } from '../src/lib/config'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { InformationLink } from '../src/components/Disclosure'
import { Badge, Button, Card, Chip, ErrorState, Loading, Notice, SectionTitle } from '../src/components/ui'
import { DetailsForm } from '../src/profile/DetailsForm'
import { haptics } from '../src/lib/haptics'
import { relative, shortDate } from '../src/lib/format'
import { AUDIT_ONLY_NOTE, foldListings, listingBadge, optionLabel, siteGone, tooManyMaybes } from '../src/lib/words'
import { useDependentName } from '../src/profile/ProfileProvider'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'
import { radius, space } from '../src/theme/tokens'

const MOCK_IMAGE = require('../assets/mock/form-confirmation.png')

const SITE_STATUS: Record<PeopleSearchSiteRow['status'], { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  found: { label: 'Found', tone: 'bad' },
  possible: { label: 'Possibly you', tone: 'warn' },
  not_found: { label: 'Not found', tone: 'good' },
  error: { label: 'Search failed', tone: 'neutral' },
  pending: { label: 'Not searched yet', tone: 'neutral' },
  skipped: { label: 'Not searched', tone: 'neutral' },
}

const LISTING_STATUS: Record<ListingStatus, string> = {
  found: 'Waiting for your answer',
  confirmed: 'You said it is you: opt-out is next',
  rejected: 'Not you',
  // "Removed" is only said once the listing's own page was read and no longer shows the person (status removed).
  submitted: 'Opt-out sent: checking that it is gone',
  awaiting_email: 'Waiting for the site’s confirmation email',
  opted_out: 'The site confirmed the request: checking that it is gone',
  removed: 'Gone: its page no longer shows you',
  reappeared: 'Back after it was removed: removing again',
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

const MODE_NOTE: Record<PeopleSearchReport['mode'], string | null> = {
  dry_run: 'Test mode: your agent searches and takes screenshots, but never submits anything to these sites.',
  approve: 'You say which listings are you. Your agent then asks the site to remove each one and keeps proof.',
  auto: null,
}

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
  const noPlan = config.mode !== 'self' && billing.status?.mode === 'live' && billing.status.removal === false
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
  // Many people with the name: say what would narrow it, before the long list.
  const crowd = d && !running ? tooManyMaybes(d, hints.data, name) : null
  const sent = listings.filter((l) => l.status === 'submitted' || l.status === 'awaiting_email' || l.status === 'opted_out').length
  const gone = listings.filter((l) => l.status === 'removed').length

  return (
    <>
      <Stack.Screen options={{ title: 'People-search scan' }} />
      {q.isPending ? (
        <Loading label="Loading your scan" />
      ) : (
        <Screen onRefresh={() => q.refetch()} width="wide" topInset={false} title="People-search scan" subtitle={`Sites that publish people’s names, addresses and relatives, searched for ${name ?? 'you'}.`}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              {auditOnly ? <Notice icon="search-outline">{AUDIT_ONLY_NOTE}</Notice> : MODE_NOTE[d.mode] ? <Notice icon={d.mode === 'dry_run' ? 'flask-outline' : 'information-circle-outline'}>{d.mode === 'approve' && name ? `You say which listings are ${name}. The agent then asks the site to remove each one and keeps proof.` : MODE_NOTE[d.mode]!}</Notice> : null}
              {noPlan ? (
                <Notice icon="card-outline" action={<Button label="See plans" size="sm" variant="secondary" onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />}>
                  This is the free audit: Sepia searches and shows what it finds. It does not ask a site to remove anything without a plan.
                </Notice>
              ) : null}
              {adding ? <Details focus={adding} onClose={() => setAdding(null)} /> : null}
              <Card style={{ gap: space.lg }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.lg }}>
                  <Stat label="Found" value={d.totals.found} />
                  <Stat label={`Possibly ${name ?? 'you'}`} value={d.totals.possible} />
                  <Stat label="Not found" value={d.totals.notFound} />
                  <Stat label="Sent, checking" value={d.totals.checking ?? sent} />
                  <Stat label="Checked gone" value={d.totals.removed ?? gone} />
                </View>
                <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'flex-start', justifyContent: 'space-between', gap: space.md }}>
                  <Text variant="caption" tone="muted" style={{ flexShrink: 1 }}>
                    {running
                      ? `Searching… ${d.scan!.sitesSearched} of ${d.scan!.sitesTotal} sites`
                      : d.scan
                        ? `Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt)}: ${d.scan.sitesTotal} site${d.scan.sitesTotal === 1 ? '' : 's'}${d.scan.trigger === 'audit' ? ' (the ones Sepia can search with plain code)' : ''}${d.nextScanAt ? ` · next ${shortDate(d.nextScanAt)}` : ''}`
                        : 'Not scanned yet.'}
                  </Text>
                  <Button label={running ? 'Scanning…' : 'Scan now'} size="sm" variant="secondary" icon="search" loading={scan.isPending} disabled={running} onPress={() => scan.mutate()} />
                </View>
                {scan.error ? (
                  <Text variant="caption" tone="danger" role="alert">
                    {scan.error instanceof Error ? scan.error.message : 'Could not start a scan.'}
                  </Text>
                ) : null}
              </Card>

              {crowd && !adding ? (
                <Notice icon="people-outline" action={<Button label="Add details" size="sm" icon="add" onPress={() => setAdding('any')} style={{ alignSelf: 'flex-start' }} />}>
                  {crowd}
                </Notice>
              ) : null}

              {found.length ? (
                <View>
                  <SectionTitle title={name ? `Where ${name} is listed` : 'Where you are listed'} note="Each site, with a screenshot of up to 3 listings as we found them." />
                  <View style={{ gap: space.md }}>
                    {found.map((s) => (
                      <SiteCard key={s.siteId} site={s} onAdd={setAdding} />
                    ))}
                  </View>
                </View>
              ) : null}

              {goneSites.length ? (
                <View>
                  <SectionTitle title="Gone" note="Asked to remove it, and its page no longer shows the listing. Each scan checks again." />
                  <View style={{ gap: space.md }}>
                    {goneSites.map((s) => (
                      <SiteCard key={s.siteId} site={s} onAdd={setAdding} />
                    ))}
                  </View>
                </View>
              ) : null}

              {clean.length ? (
                <View>
                  <SectionTitle title="Not found" note={name ? `No listing we could read is clearly ${name}. ${name} may still be listed.` : 'No listing we could read is clearly you. You may still be listed.'} />
                  <Card padded={false}>
                    {clean.map((s, i) => (
                      <SiteLine key={s.siteId} site={s} last={i === clean.length - 1} />
                    ))}
                  </Card>
                </View>
              ) : null}

              {other.length ? (
                <View>
                  <SectionTitle title="Not searched" note="Sites that could not be read this time, are not part of this scan, or need an account to search." />
                  <Card padded={false}>
                    {other.map((s, i) => (
                      <SiteLine key={s.siteId} site={s} last={i === other.length - 1} />
                    ))}
                  </Card>
                </View>
              ) : null}

              {adding ? null : <Details focus={null} />}
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 110, gap: 2 }}>
      <Text variant="number">{value}</Text>
      <Text variant="caption" tone="muted">
        {label}
      </Text>
    </View>
  )
}

function SiteLine({ site, last }: { site: PeopleSearchSiteRow; last: boolean }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  const st = SITE_STATUS[site.status]
  const shot = site.resultsScreenshotUrl
  return (
    <View style={{ padding: space.md, paddingHorizontal: space.lg, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, gap: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">{site.name}</Text>
          <Text variant="caption" tone="muted">
            {site.domain}
            {site.searchedAt ? ` · ${shortDate(site.searchedAt)}` : ''}
            {site.note ? ` · ${site.note}` : ''}
          </Text>
        </View>
        <Chip label={st.label} tone={st.tone} />
      </View>
      {shot ? (
        <>
          <Button label={open ? 'Hide the results page' : 'See the results page we got'} size="sm" variant="ghost" icon={open ? 'chevron-up' : 'image-outline'} onPress={() => setOpen(!open)} style={{ alignSelf: 'flex-start' }} />
          {open ? <Shot path={shot} label={`Screenshot of ${site.name}'s results page for your search`} /> : null}
        </>
      ) : null}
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

function SiteCard({ site, onAdd }: { site: PeopleSearchSiteRow; onAdd: (d: AddDetail) => void }) {
  const name = useDependentName()
  const [open, setOpen] = useState(false)
  const { first, more } = foldListings(site.listings)
  const st = siteGone(site) ? { label: 'Gone', tone: 'good' as const } : site.status === 'possible' && name ? { ...SITE_STATUS.possible, label: `Possibly ${name}` } : SITE_STATUS[site.status]
  return (
    <Card style={{ gap: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        <Text variant="headline" style={{ flexShrink: 1 }}>
          {site.name}
        </Text>
        <Chip label={st.label} tone={st.tone} />
        <Chip label={site.domain} icon="globe-outline" />
      </View>
      {[...first, ...(open ? more : [])].map((l) => (
        <Listing key={l.id} site={site} listing={l} onAdd={onAdd} />
      ))}
      {more.length ? (
        <Button
          label={open ? 'Show fewer' : `Show ${more.length} more that may be ${name ?? 'you'}`}
          size="sm"
          variant="secondary"
          icon={open ? 'chevron-up' : 'chevron-down'}
          aria-expanded={open}
          onPress={() => setOpen(!open)}
          style={{ alignSelf: 'flex-start' }}
        />
      ) : null}
      {site.resultsScreenshotUrl ? <SiteResults site={site} /> : null}
    </Card>
  )
}

function SiteResults({ site }: { site: PeopleSearchSiteRow }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={{ gap: space.sm }}>
      <Button label={open ? 'Hide the results page' : 'See the results page we got'} size="sm" variant="ghost" icon={open ? 'chevron-up' : 'image-outline'} onPress={() => setOpen(!open)} style={{ alignSelf: 'flex-start' }} />
      {open ? <Shot path={site.resultsScreenshotUrl!} label={`Screenshot of ${site.name}'s results page for your search`} /> : null}
    </View>
  )
}

function Listing({ site, listing, onAdd }: { site: PeopleSearchSiteRow; listing: PeopleSearchListing; onAdd: (d: AddDetail) => void }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<boolean | null>(null)
  const openLink = useOpenLink()
  const name = useDependentName()
  const badge = listingBadge(listing, name)
  const auditOnly = useAuditOnly()
  const answer = useMutation({
    mutationFn: (isMe: boolean) => api.confirmListing(listing.id, isMe),
    onMutate: (isMe) => setPicked(isMe),
    onSuccess: (r) => {
      haptics.success()
      qc.setQueryData(queryKeys.peopleSearch, r)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
    },
    onError: () => setPicked(null),
  })
  const shot = listing.screenshotUrl
  return (
    <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.lg, borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.md }}>
      <View style={{ flex: 1, gap: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
          <Text variant="bodyStrong">
            {listing.name}
            {listing.age ? `, ${listing.age}` : ''}
          </Text>
          <Badge label={badge.label} tone={badge.tone} />
        </View>
        {listing.locations.length ? (
          <Text variant="callout" tone="muted">
            {listing.locations.slice(0, 4).join(' · ')}
          </Text>
        ) : null}
        {listing.relatives.length ? (
          <Text variant="caption" tone="muted">
            Relatives listed: {listing.relatives.slice(0, 4).join(', ')}
          </Text>
        ) : null}
        <View style={{ gap: 2 }}>
          {/* Why it may be them, while that is still the question. */}
          {(badge.guess ? listing.reasons : []).map((r) => (
            <Text key={r} variant="caption" tone="faint">
              {r}
            </Text>
          ))}
        </View>
        <Pressable role="link" accessibilityLabel={`Open this listing on ${site.name}`} onPress={() => void openLink(listing.listingUrl)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="open-outline" size={14} color={c.brand} />
          <Text variant="caption" tone="brand" numberOfLines={1} style={{ flexShrink: 1 }}>
            {listing.listingUrl.replace(/^https:\/\/(www\.)?/, '')}
          </Text>
        </Pressable>
        <Text variant="caption" tone="muted">
          {auditOnly && listing.status === 'confirmed' ? `You said it is you. Nothing is sent.${site.optOutUrl ? ' You can ask the site yourself:' : ''}` : LISTING_STATUS[listing.status]}
          {listing.status === 'manual' && listing.needs ? `: ${NEEDS_NOTE[listing.needs]}` : ''}
        </Text>
        {listing.status === 'manual' && isAddDetail(listing.needs) ? (
          <Button label={listing.needs === 'birthYear' ? 'Add your birth year' : 'Add your date of birth'} size="sm" icon="add" onPress={() => onAdd(listing.needs as AddDetail)} style={{ alignSelf: 'flex-start' }} />
        ) : null}
        {listing.optOut ? (
          <View style={{ gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: c.sunken }}>
            <Text variant="caption" style={{ fontWeight: '700' }}>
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
        {listing.status === 'found' ? (
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', marginTop: space.xs }}>
            <Button label={optionLabel(LISTING_ANSWERS.yes, name)} size="sm" loading={answer.isPending && picked === true} disabled={answer.isPending} onPress={() => answer.mutate(true)} />
            <Button label={optionLabel(LISTING_ANSWERS.no, name)} size="sm" variant="secondary" loading={answer.isPending && picked === false} disabled={answer.isPending} onPress={() => answer.mutate(false)} />
          </View>
        ) : null}
        {answer.error ? (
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
  if (!open) {
    return (
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text variant="bodyStrong">Help your agent recognise you</Text>
          <Text variant="caption" tone="muted">
            A birth year, places you lived and relatives’ names tell you apart from people with the same name, so it asks you less. Each one says who gets it.
          </Text>
        </View>
        <Button label="Add details" size="sm" variant="secondary" onPress={() => setOpen(true)} />
      </Card>
    )
  }
  return (
    <Card style={{ gap: space.lg }}>
      <View style={{ gap: space.xs }}>
        <Text variant="bodyStrong">{isAddDetail(focus) ? 'Add what the site requires' : 'Help your agent recognise you'}</Text>
        <Text variant="caption" tone="muted">
          All optional. Under each one: what it is for and who receives it.
        </Text>
      </View>
      <DetailsForm key={focus ?? 'all'} focus={isAddDetail(focus) ? focus : undefined} onDone={() => (onClose ? onClose() : setOpen(false))} />
      <InformationLink />
    </Card>
  )
}
