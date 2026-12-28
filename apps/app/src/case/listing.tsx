import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LISTING_ANSWERS, type CaseNow, type ListingShownBy } from '@sepia/contracts'
import { api, queryKeys, type PeopleSearchListing, type PeopleSearchSiteRow } from '../api'
import { Answered } from '../components/dashboard'
import { LinkRow } from '../components/Linked'
import { Shot } from '../components/SiteProof'
import { Text } from '../components/Text'
import { Actions, Button, Dot, Facts, Section } from '../components/ui'
import { factRows, removalSteps, type Question } from '../lib/case'
import { stamp } from '../lib/format'
import { haptics } from '../lib/haptics'
import { NATIVE } from '../lib/platform'
import { outbox, Undone, useOutbox } from '../lib/undo'
import { optionLabel } from '../lib/words'
import { useDependentName } from '../profile/ProfileProvider'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** "Yes, that's me" and "Not me" for one listing. On a phone the answer can be taken back for some seconds (lib/undo.ts). */
export function ListingAnswer({ listing }: { listing: PeopleSearchListing }) {
  const qc = useQueryClient()
  const name = useDependentName()
  const [picked, setPicked] = useState<boolean | null>(null)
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
  const held = useOutbox().answers.get(`listing-${listing.id}`)
  if (NATIVE && held !== undefined) return <Answered id={`listing-${listing.id}`} answer={held} />
  return (
    <>
      <Actions>
        <Button label={optionLabel(LISTING_ANSWERS.yes, name)} size="sm" loading={answer.isPending && picked === true} disabled={answer.isPending} onPress={() => answer.mutate(true)} />
        <Button label={optionLabel(LISTING_ANSWERS.no, name)} size="sm" variant="secondary" loading={answer.isPending && picked === false} disabled={answer.isPending} onPress={() => answer.mutate(false)} />
      </Actions>
      {answer.error && !(answer.error instanceof Undone) ? (
        <Text variant="caption" tone="danger" role="alert">
          {answer.error instanceof Error ? answer.error.message : 'Could not send your answer.'}
        </Text>
      ) : null}
    </>
  )
}

/** The one question that comes first, with what the listing shows next to what the person told us, and its picture. */
export function IsThisYou({ q, note }: { q: Question; note: string }) {
  const { c } = useTheme()
  const { wide, large } = useLayout()
  const name = useDependentName()
  const { site, listing: l } = q
  const rows = factRows(l.facts ?? [])
  const source = l.shownBy ? `Shown by ${l.shownBy.engine}, as a page on ${site.name}. We have not read the page itself.` : l.givenByYou ? `You gave us this page on ${site.name}. We could not read it.` : `On ${site.name}`
  return (
    <Section title={`Is this ${name ?? 'you'}?`} note={q.more ? `${q.more} more ${q.more === 1 ? 'question' : 'questions'} after this one.` : undefined} stacked>
      <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.xl }}>
        <View style={{ flex: wide ? 1 : undefined, gap: space.md }}>
          <View style={{ gap: 2 }}>
            <Text variant="title">
              {l.name}
              {l.age ? `, ${l.age}` : ''}
            </Text>
            <Text variant="callout" tone="muted">
              {source}
            </Text>
          </View>
          {rows.length ? (
            <View role="list">
              {rows.map((r, i) => (
                <View key={`${r.label}-${r.shown}`} role="listitem" style={{ flexDirection: large ? 'column' : 'row', gap: large ? space.xs : space.lg, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
                  <Text variant="micro" tone="muted" style={large ? undefined : { width: 84, lineHeight: 22 }}>
                    {r.label}
                  </Text>
                  <View style={large ? undefined : { flex: 1 }}>
                    <Text variant="callout">{r.shown}</Text>
                    <Text variant="caption" tone={r.fits === false ? 'danger' : 'muted'}>
                      {r.says}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          ) : (
            <Text variant="callout" tone="muted">
              {[l.locations.slice(0, 4).join(' · '), ...l.reasons].filter(Boolean).join(' ')}
            </Text>
          )}
          <View style={{ marginVertical: -space.sm }}>
            <LinkRow label={`Open the page on ${site.name}`} url={l.listingUrl} last />
          </View>
          <ListingAnswer listing={l} />
          <Text variant="caption" tone="muted">
            {note}
          </Text>
        </View>
        {l.screenshotUrl ? (
          <View style={{ flex: wide ? 1 : undefined, alignSelf: wide ? 'flex-start' : undefined }}>
            <Shot path={l.screenshotUrl} label={l.shownBy ? `Screenshot of what ${l.shownBy.engine} showed` : `Screenshot of the listing on ${site.name} as it was found`} />
          </View>
        ) : null}
      </View>
    </Section>
  )
}

/** What a search engine showed about a listing: proof of that, and of nothing else. */
export function EngineProof({ shown: s, siteName }: { shown: ListingShownBy; siteName: string }) {
  const [open, setOpen] = useState(false)
  const hash = (v: string) => (
    <Text variant="caption" mono tone="muted" selectable>
      {v}
    </Text>
  )
  return (
    <View style={{ gap: space.md }}>
      <Pressable role="button" aria-expanded={open} accessibilityLabel={`${open ? 'Hide' : 'See'} what ${s.engine} showed about the page on ${siteName}`} onPress={() => setOpen(!open)} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
        <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
          {open ? 'Hide' : 'See'} what {s.engine} showed
        </Text>
      </Pressable>
      {open ? (
        <>
          <Facts
            quiet
            items={[
              { k: 'Searched for', v: s.query },
              { k: 'Time', v: stamp(s.at) },
              ...(s.title ? [{ k: 'Title', v: s.title }] : []),
              ...(s.snippet ? [{ k: 'Text', v: s.snippet }] : []),
              { k: 'It proves', v: `That ${s.engine} showed this then. Not that the page is about you, and not that it is still up.` },
              ...(s.textSha256 ? [{ k: 'Text sha256', v: hash(s.textSha256) }] : []),
              ...(s.screenshotSha256 ? [{ k: 'Screenshot sha256', v: hash(s.screenshotSha256) }] : []),
            ]}
          />
          {s.screenshotUrl ? <Shot path={s.screenshotUrl} label={`Screenshot of the result ${s.engine} showed`} /> : null}
        </>
      ) : null}
    </View>
  )
}

/** The removal of one listing, step by step, up to the proof. */
export function RemovalProgress({ listing, site, c: now }: { listing: PeopleSearchListing; site: PeopleSearchSiteRow; c: CaseNow }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  const steps = removalSteps(listing, site, now, useDependentName())
  if (!steps) return null
  const said = { done: 'Done', now: 'Now', next: 'Still to come' }
  return (
    <View role="list" accessibilityLabel={`Removal from ${site.name}`} style={{ gap: space.md }}>
      {steps.map((s) => (
        <View key={s.label} role="listitem" aria-label={`${said[s.state]}: ${s.label}${s.detail ? `. ${s.detail}` : ''}`} style={{ flexDirection: 'row', gap: 10 }}>
          <View aria-hidden style={{ height: 22 * scale, width: 8, justifyContent: 'center', alignItems: 'center' }}>
            {s.state === 'next' ? <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1, borderColor: c.muted }} /> : <Dot size={8} color={s.state === 'done' ? c.group.removed : c.brand} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="callout" tone={s.state === 'next' ? 'muted' : 'ink'}>
              {s.label}
            </Text>
            {s.detail ? (
              <Text variant="caption" tone="muted">
                {s.detail}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  )
}
