import { useState } from 'react'
import { Linking, Pressable, View } from 'react-native'
import { Stack } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ListingStatus } from '@sepia/contracts'
import { api, queryKeys, usePeopleSearch, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow } from '../src/api'
import { MOCK_SCREENSHOT } from '../src/api/mock'
import { ApiImage } from '../src/components/ApiImage'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Badge, Button, Card, Chip, ErrorState, Field, Loading, Notice, SectionTitle } from '../src/components/ui'
import { haptics } from '../src/lib/haptics'
import { relative, shortDate } from '../src/lib/format'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'
import { radius, space } from '../src/theme/tokens'

const MOCK_IMAGE = require('../assets/mock/form-confirmation.png')

const SITE_STATUS: Record<PeopleSearchSiteRow['status'], { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  found: { label: 'Found', tone: 'bad' },
  possible: { label: 'Possibly you', tone: 'warn' },
  not_found: { label: 'Not found', tone: 'good' },
  error: { label: 'Search failed', tone: 'neutral' },
  pending: { label: 'Not searched yet', tone: 'neutral' },
  skipped: { label: 'Not searchable', tone: 'neutral' },
}

const LISTING_STATUS: Record<ListingStatus, string> = {
  found: 'Waiting for your answer',
  confirmed: 'Removal requested',
  rejected: 'Not you',
  submitted: 'Opt-out submitted',
  awaiting_email: 'Waiting for the site’s confirmation email',
  opted_out: 'Removed',
  removed: 'Gone (checked by a re-scan)',
  reappeared: 'Back after an opt-out: removing again',
  manual: 'Needs a step Sepia can’t do yet',
  failed: 'Needs you: the opt-out kept failing',
  id_refused: 'Wanted an ID document: refused',
}

const MODE_NOTE: Record<PeopleSearchReport['mode'], string | null> = {
  dry_run: 'Test mode: your agent searches and takes screenshots, but never submits anything to these sites.',
  approve: 'Your agent asks the site to remove each listing you confirm.',
  auto: null,
}

/** The free audit's people-search report: per site, found / possibly / not found, with screenshots and links. */
export default function PeopleSearchScreen() {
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
  const running = d?.scan?.status === 'running'
  const found = d?.sites.filter((s) => s.status === 'found' || s.status === 'possible') ?? []
  const clean = d?.sites.filter((s) => s.status === 'not_found') ?? []
  const other = d?.sites.filter((s) => s.status === 'error' || s.status === 'pending' || s.status === 'skipped') ?? []

  return (
    <>
      <Stack.Screen options={{ title: 'People-search scan' }} />
      {q.isPending ? (
        <Loading label="Loading your scan" />
      ) : (
        <Screen onRefresh={() => q.refetch()} width="wide" topInset={false} title="People-search scan" subtitle="Sites that publish people’s names, addresses and relatives, searched for you.">
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              {MODE_NOTE[d.mode] ? <Notice icon="flask-outline">{MODE_NOTE[d.mode]!}</Notice> : null}
              <Card style={{ gap: space.lg }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.lg }}>
                  <Stat label="Found" value={d.totals.found} />
                  <Stat label="Possibly you" value={d.totals.possible} />
                  <Stat label="Not found" value={d.totals.notFound} />
                  <Stat label="Removed" value={d.totals.optedOut} />
                </View>
                <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'flex-start', justifyContent: 'space-between', gap: space.md }}>
                  <Text variant="caption" tone="muted" style={{ flexShrink: 1 }}>
                    {running
                      ? `Searching… ${d.scan!.sitesSearched} of ${d.scan!.sitesTotal} sites`
                      : d.scan
                        ? `Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt)}${d.nextScanAt ? ` · next ${shortDate(d.nextScanAt)}` : ''}`
                        : 'Not scanned yet. Your agent scans on its own once you are set up.'}
                  </Text>
                  <Button label={running ? 'Scanning…' : 'Scan now'} size="sm" variant="secondary" icon="search" loading={scan.isPending} disabled={running} onPress={() => scan.mutate()} />
                </View>
                {scan.error ? (
                  <Text variant="caption" tone="danger" role="alert">
                    {scan.error instanceof Error ? scan.error.message : 'Could not start a scan.'}
                  </Text>
                ) : null}
              </Card>

              {found.length ? (
                <View>
                  <SectionTitle title="Where you are listed" note="Each listing, with a screenshot of the page as we found it." />
                  <View style={{ gap: space.md }}>
                    {found.map((s) => (
                      <SiteCard key={s.siteId} site={s} />
                    ))}
                  </View>
                </View>
              ) : null}

              {clean.length ? (
                <View>
                  <SectionTitle title="Not found" note="Searched, nothing that looks like you." />
                  <Card padded={false}>
                    {clean.map((s, i) => (
                      <SiteLine key={s.siteId} site={s} last={i === clean.length - 1} />
                    ))}
                  </Card>
                </View>
              ) : null}

              {other.length ? (
                <View>
                  <SectionTitle title="Not searched" note="Sites that failed this time (retried daily) or need an account to search." />
                  <Card padded={false}>
                    {other.map((s, i) => (
                      <SiteLine key={s.siteId} site={s} last={i === other.length - 1} />
                    ))}
                  </Card>
                </View>
              ) : null}

              <Hints />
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
  const st = SITE_STATUS[site.status]
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingHorizontal: space.lg, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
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
  )
}

function SiteCard({ site }: { site: PeopleSearchSiteRow }) {
  const st = SITE_STATUS[site.status]
  return (
    <Card style={{ gap: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        <Text variant="headline" style={{ flexShrink: 1 }}>
          {site.name}
        </Text>
        <Chip label={st.label} tone={st.tone} />
        <Chip label={site.domain} icon="globe-outline" />
      </View>
      {site.listings.map((l) => (
        <Listing key={l.id} site={site} listing={l} />
      ))}
    </Card>
  )
}

function Listing({ site, listing }: { site: PeopleSearchSiteRow; listing: PeopleSearchListing }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<boolean | null>(null)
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
          <Badge label={listing.verdict === 'match' ? 'Likely you' : 'Maybe you'} tone={listing.verdict === 'match' ? 'warn' : 'neutral'} />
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
          {listing.reasons.map((r) => (
            <Text key={r} variant="caption" tone="faint">
              {r}
            </Text>
          ))}
        </View>
        <Pressable role="link" accessibilityLabel={`Open this listing on ${site.name}`} onPress={() => void Linking.openURL(listing.listingUrl)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="open-outline" size={14} color={c.brand} />
          <Text variant="caption" tone="brand" numberOfLines={1} style={{ flexShrink: 1 }}>
            {listing.listingUrl.replace(/^https:\/\/(www\.)?/, '')}
          </Text>
        </Pressable>
        <Text variant="caption" tone="muted">
          {LISTING_STATUS[listing.status]}
          {listing.needs ? ` (${listing.needs === 'phone' ? 'a phone call' : 'an account'})` : ''}
        </Text>
        {listing.optOut ? (
          <Text variant="caption" tone="faint">
            {listing.optOut.dryRun ? 'Planned' : 'Tried'} {relative(listing.optOut.at)}: {listing.optOut.notes}
          </Text>
        ) : null}
        {listing.status === 'found' ? (
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', marginTop: space.xs }}>
            <Button label="Yes, that's me" size="sm" loading={answer.isPending && picked === true} disabled={answer.isPending} onPress={() => answer.mutate(true)} />
            <Button label="Not me" size="sm" variant="secondary" loading={answer.isPending && picked === false} disabled={answer.isPending} onPress={() => answer.mutate(false)} />
          </View>
        ) : null}
        {answer.error ? (
          <Text variant="caption" tone="danger" role="alert">
            {answer.error instanceof Error ? answer.error.message : 'Could not send your answer.'}
          </Text>
        ) : null}
      </View>
      {shot ? (
        <View style={{ flex: wide ? 1 : undefined, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
          <ApiImage path={shot} fallback={shot === MOCK_SCREENSHOT ? MOCK_IMAGE : undefined} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={`Screenshot of your listing on ${site.name}`} />
        </View>
      ) : null}
    </View>
  )
}

/** Optional details that make matching sharper (a birth year, never a date; never an ID). */
function Hints() {
  const [open, setOpen] = useState(false)
  const [birthYear, setBirthYear] = useState('')
  const [pastCities, setPastCities] = useState('')
  const [relatives, setRelatives] = useState('')
  const save = useMutation({
    mutationFn: () =>
      api.saveSearchHints({
        birthYear: /^\d{4}$/.test(birthYear.trim()) ? Number(birthYear.trim()) : null,
        pastCities: pastCities
          .split(';')
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => {
            const [city, region] = p.split(',').map((x) => x.trim())
            return { city: city!, ...(region ? { region } : {}) }
          }),
        relatives: relatives
          .split(',')
          .map((r) => r.trim())
          .filter((r) => r.length >= 2),
      }),
    onSuccess: () => haptics.success(),
  })
  if (!open) {
    return (
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">Help your agent recognise you</Text>
          <Text variant="caption" tone="muted">
            A birth year, places you lived and relatives’ names let it tell you apart from people with the same name, so it asks you less.
          </Text>
        </View>
        <Button label="Add details" size="sm" variant="secondary" onPress={() => setOpen(true)} />
      </Card>
    )
  }
  return (
    <Card style={{ gap: space.md }}>
      <Text variant="bodyStrong">Help your agent recognise you</Text>
      <Field label="Birth year" value={birthYear} onChangeText={setBirthYear} keyboardType="number-pad" placeholder="1988" maxLength={4} help="Only the year. Never your full date of birth." />
      <Field label="Places you lived before" value={pastCities} onChangeText={setPastCities} placeholder="Portland, OR; Fresno, CA" help="City and state, separated by semicolons." />
      <Field label="Relatives’ names" value={relatives} onChangeText={setRelatives} placeholder="Riley Example, Sam Example" help="As a people-search site might list them, separated by commas." />
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <Button label={save.isSuccess ? 'Saved' : 'Save'} size="sm" loading={save.isPending} onPress={() => save.mutate()} />
        <Button label="Close" size="sm" variant="ghost" onPress={() => setOpen(false)} />
      </View>
      {save.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {save.error instanceof Error ? save.error.message : 'Could not save.'}
        </Text>
      ) : null}
    </Card>
  )
}
