import { useRef, useState, type ComponentRef } from 'react'
import { View, type ScrollView } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useAuditOnly, usePeopleSearch, type PeopleSearchReport } from '../src/api'
import { useBilling } from '../src/billing/useBilling'
import { useStanding } from '../src/billing/useStanding'
import { BetterDetails, DRY_RUN_NOTE, NeedsYou } from '../src/case/Ask'
import { Listings } from '../src/case/Listings'
import { MockScenes } from '../src/case/MockScenes'
import { Band, Link, Opens, useFocusOn } from '../src/case/parts'
import { OtherSites, WhatWeDid } from '../src/case/Rest'
import { Screen } from '../src/components/Screen'
import { PlainWords, Text } from '../src/components/Text'
import { Button, ErrorState, Loading } from '../src/components/ui'
import { answer, asks, inTurn, isAskedAbout, isBirthDetail, keepShown, live, restSaid, rows, searchedSaid, timeline, type About, type Ask, type Row } from '../src/lib/case'
import { haptics } from '../src/lib/haptics'
import { AUDIT_ONLY_NOTE } from '../src/lib/words'
import { useDependentName } from '../src/profile/ProfileProvider'
import { space } from '../src/theme/tokens'

/**
 * Where am I listed, what is being done, do you need me, and is it really gone? The answer first, on ink; then the one thing
 * that needs the person; then each listing as a line that opens to its story and proof; then the other sites. What it says
 * is worked out in src/lib/case.ts.
 */
export default function PeopleSearchScreen() {
  const q = usePeopleSearch()
  const d = q.data
  return (
    <PlainWords.Provider value>
      <Stack.Screen options={{ title: 'People-search sites' }} />
      {d ? (
        <Page d={d} error={q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null} onRefresh={() => q.refetch()} />
      ) : (
        <Screen width="column" topInset={false} band={<Band said={null} live={null} share={null} />}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Loading label="Loading what we found" />}
        </Screen>
      )}
    </PlainWords.Provider>
  )
}

/** What a listing waits for, among everything that is asked. */
const askFor = (all: readonly Ask[], r: Row): Ask | undefined => all.find((a) => isAskedAbout(a, r) || (a.kind === 'detail' && r.listing.status === 'manual' && r.listing.needs === a.detail))

function Page({ d, error, onRefresh }: { d: PeopleSearchReport; error: React.ReactNode; onRefresh: () => Promise<unknown> }) {
  const { add } = useLocalSearchParams<{ add?: string }>()
  const qc = useQueryClient()
  const billing = useBilling()
  const standing = useStanding()
  const auditOnly = useAuditOnly()
  const about: About = { name: useDependentName(), mode: d.mode, standing, auditOnly, c: d.case ?? null, now: Date.now() }
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const scan = useMutation({
    mutationFn: () => api.startScan(),
    onSuccess: (r) => {
      haptics.success()
      qc.setQueryData(queryKeys.peopleSearch, r)
      scroll.current?.scrollTo({ y: 0, animated: true })
    },
  })

  // One at a time. A card that asks for a birth year leads here with it on top, also when no listing waits for it.
  const [extra, setExtra] = useState(isBirthDetail(add) ? add : null)
  const [shown, setShown] = useState<string | null>(extra)
  const [putOff, setPutOff] = useState<string[]>([])
  const [after, setAfter] = useState<{ says: string; details: boolean } | null>(null)
  const open = asks(d, about.c)
  const queue = inTurn(extra && !open.some((a) => a.id === extra) ? [{ id: extra, kind: 'detail', detail: extra, site: null, taskId: null }, ...open] : open, putOff)
  const current = keepShown(queue, shown)
  if (current && current.id !== shown) setShown(current.id)
  const { ref: here, answered } = useFocusOn(current?.id ?? 'none')

  const running = d.scan?.status === 'running'
  const listings = rows(d, about)
  const said = answer(d, about)
  const nowDoing = live(d, about)
  const others = restSaid(d, !!said.limit)
  const scanError = scan.error ? (
    <Text tone="danger" role="alert">
      {scan.error instanceof Error ? scan.error.message : 'Could not start a search.'}
    </Text>
  ) : null
  const search = (
    <>
      <Button label={d.scan ? 'Search again now' : 'Search now'} loading={scan.isPending} onPress={() => scan.mutate()} style={{ alignSelf: 'flex-start' }} />
      {scanError}
    </>
  )
  // Beside the answer where a removal waits for it, under the question while there is one, and otherwise a line further down.
  const waits = listings.some((r) => r.stand.place === 'wait')
  const plans = standing.noPlan && !billing.shut ? (billing.byCode ? 'Use a code to start removal' : 'See plans to start removal') : null
  const toPlans = () => router.push('/plan')
  const top = plans && waits && !current

  return (
    <Screen
      scrollRef={scroll}
      onRefresh={onRefresh}
      width="column"
      topInset={false}
      contentStyle={{ gap: space.xxxl }}
      band={<Band said={said} live={nowDoing} share={running ? d.scan!.sitesSearched / Math.max(1, d.scan!.sitesTotal) : null} action={top ? <Button label={plans} onPress={toPlans} style={{ alignSelf: 'flex-start', marginTop: space.sm }} /> : !d.scan ? <View style={{ marginTop: space.sm, gap: space.sm }}>{search}</View> : null} />}
    >
      {error}

      {after || current ? (
        <View>
          <View accessibilityLiveRegion="polite" aria-live="polite">
            {after && (after.says || !current) ? (
              <Text ref={current ? undefined : here} tabIndex={-1} tone="muted" style={[{ outlineStyle: 'none' } as object, current ? { marginBottom: space.xl } : null]}>
                {[after.says, current ? '' : 'That is all we need from you.'].filter(Boolean).join(' ')}
              </Text>
            ) : null}
          </View>
          {after?.details ? <BetterDetails name={about.name} /> : null}
          {current ? (
            <View style={after?.details ? { marginTop: space.xl } : undefined}>
              <NeedsYou
                ask={current}
                rest={queue.filter((a) => a.id !== current.id)}
                about={about}
                report={d}
                plans={plans ? <Link role="link" label={plans} onPress={toPlans} /> : null}
                at={here}
                onDone={(says, more) => (answered(), setAfter({ says, details: more === 'details' }), setExtra(null), setShown(null))}
                onLater={queue.length > 1 ? () => (answered(), setAfter(null), setShown(null), setPutOff([...putOff.filter((id) => id !== current.id), current.id])) : undefined}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <Listings
        // What is asked above is not said twice.
        rows={listings.filter((r) => !isAskedAbout(current, r))}
        about={about}
        waiting={(r) => {
          const a = r.stand.place === 'you' ? askFor(open, r) : undefined
          return a && a.id !== current?.id ? a : null
        }}
        onAsk={(id) => {
          answered()
          setAfter(null)
          setShown(id)
          scroll.current?.scrollTo({ y: 0, animated: true })
        }}
      />

      {d.scan || others ? (
        <View style={{ gap: space.lg }}>
          <View>
            {others ? (
              <Opens label={others} first>
                <OtherSites d={d} about={about} />
              </Opens>
            ) : null}
            {timeline(d, about).length || about.c?.later.length ? (
              <Opens label="Everything we did" first={!others}>
                <WhatWeDid d={d} about={about} />
              </Opens>
            ) : null}
          </View>
          {standing.noPlan ? (
            <View>
              <Text tone="muted" style={{ maxWidth: 660 }}>
                The free audit only searches. We ask sites to remove {about.name ?? 'you'} once you have a plan.
              </Text>
              {plans && !top && current?.kind !== 'question' ? <Link role="link" label={plans} onPress={toPlans} /> : null}
            </View>
          ) : null}
          {listings.length && current?.kind !== 'question' && (auditOnly || d.mode === 'dry_run') ? <Text tone="muted" style={{ maxWidth: 660 }}>{auditOnly ? AUDIT_ONLY_NOTE : DRY_RUN_NOTE}</Text> : null}
          {running || !d.scan ? null : d.scan.status === 'failed' ? (
            <View style={{ gap: space.md }}>
              <Text tone="danger">{searchedSaid(d, about.now, nowDoing?.id === 'next')}</Text>
              {search}
            </View>
          ) : (
            <View>
              <Text tone="muted" style={{ maxWidth: 660 }}>{searchedSaid(d, about.now, nowDoing?.id === 'next')}</Text>
              <Link label={scan.isPending ? 'Starting a search' : 'Search again now'} quiet onPress={() => (scan.isPending ? undefined : scan.mutate())} />
              {scanError}
            </View>
          )}
        </View>
      ) : null}
      <MockScenes />
    </Screen>
  )
}
