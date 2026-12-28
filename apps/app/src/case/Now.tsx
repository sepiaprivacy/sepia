import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CaseNow, CaseStep } from '@sepia/contracts'
import { api, queryKeys, type PeopleSearchReport } from '../api'
import { Text } from '../components/Text'
import { PulseDot, Row, Rows, Section, Segmented } from '../components/ui'
import { haptics } from '../lib/haptics'
import { caseLine } from '../lib/case'
import { dayLabel, shortDate, time } from '../lib/format'
import { useDependentName } from '../profile/ProfileProvider'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** Finished steps shown before "Show all". */
const STEPS_FIRST = 8

/**
 * What the agent is doing for this person now, and why, in one line each. Below it, on request, what it did and what came of
 * it, and what it has planned. The sentences come from the server; nothing here is estimated.
 */
export function RightNow({ c: now, scan }: { c: CaseNow; scan: PeopleSearchReport['scan'] }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  const name = useDependentName()
  const [open, setOpen] = useState<'done' | 'later' | null>(null)
  const running = now.now.filter((s) => s.state === 'now')
  const shown = running.length ? running : now.now.slice(0, 1)
  const waiting = now.now.length - shown.length
  const busy = now.state === 'working' || now.state === 'deciding'
  const searching = scan?.status === 'running'
  return (
    <Section title="Right now" note={searching ? `${scan.sitesSearched} of ${scan.sitesTotal} sites have answered or turned us away.` : undefined}>
      {/* The one thing on the page that changes by itself: read out when it does, and nothing else is. */}
      <View accessibilityLiveRegion="polite" aria-live="polite" style={{ gap: space.lg }}>
        {(shown.length ? shown : [null]).map((s) => (
          <View key={s?.id ?? 'state'} style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ height: 24 * scale, justifyContent: 'center' }}>
              <PulseDot on={busy} color={busy || now.state === 'needs_you' ? c.brand : c.faint} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="bodyStrong">{s ? s.what : caseLine(now, name)}</Text>
              {s?.why ? (
                <Text variant="callout" tone="muted">
                  {s.why}
                </Text>
              ) : !s && now.state === 'quiet' && now.later[0] ? (
                <Text variant="callout" tone="muted">
                  {now.later[0].what}.
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>
      {waiting > 0 ? (
        <Text variant="caption" tone="muted">
          {waiting} more {waiting === 1 ? 'step waits its' : 'steps wait their'} turn. A site gets one visit at a time.
        </Text>
      ) : null}
      {now.done.length || now.later.length ? (
        <View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xl }}>
            {(['done', 'later'] as const).map((k) =>
              now[k].length ? (
                <TextButton key={k} label={`${k === 'done' ? 'What it did, and why' : 'What is planned'} (${now[k].length})`} expanded={open === k} onPress={() => setOpen(open === k ? null : k)} />
              ) : null,
            )}
          </View>
          {open && now[open].length ? <Steps key={open} steps={now[open]} /> : null}
        </View>
      ) : null}
    </Section>
  )
}

function TextButton({ label, expanded, onPress }: { label: string; expanded?: boolean; onPress: () => void }) {
  return (
    <Pressable role="button" aria-expanded={expanded} accessibilityLabel={label} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
      <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Pressable>
  )
}

function Steps({ steps }: { steps: CaseStep[] }) {
  const { c } = useTheme()
  const [all, setAll] = useState(false)
  return (
    <View>
      <View role="list">
        {(all ? steps : steps.slice(0, STEPS_FIRST)).map((s, i) => (
          <View key={s.id} role="listitem" style={{ paddingVertical: space.md, borderTopWidth: i ? 1 : 0, borderTopColor: c.line, gap: 2 }}>
            <Text variant="callout" style={{ fontWeight: '500' }}>
              {s.what}
            </Text>
            {s.result ? <Text variant="callout">{s.result}</Text> : null}
            {s.why ? (
              <Text variant="caption" tone="muted">
                Why: {s.why}
              </Text>
            ) : null}
            <Text variant="caption" tone="muted">
              {s.state === 'later' ? `On ${shortDate(s.at)}` : `${dayLabel(s.at)}, ${time(s.at)}`}
            </Text>
          </View>
        ))}
      </View>
      {steps.length > STEPS_FIRST ? <TextButton label={all ? 'Show fewer' : `Show all ${steps.length}`} onPress={() => setAll(!all)} /> : null}
    </View>
  )
}

/** Cards of the case that wait for the person: steps only their own browser can take, and the question about search engines. */
export function CaseCards({ c }: { c: CaseNow }) {
  if (!c.cards.length) return null
  const hands = c.cards.some((x) => x.kind !== 'web')
  return (
    <Section title={hands ? 'Your turn' : 'One more question'} note={hands ? 'Some sites do not let our browser in. Each of these has everything ready for yours.' : undefined}>
      <Rows>
        {c.cards.map((x, i) => (
          <Row key={x.taskId} label={x.title} detail={x.kind === 'search' ? 'Open a ready search, paste the address of the listing, done.' : x.kind === 'removal' ? 'Open the page, take the step, tell us that it is done.' : 'Yes or no. The rest goes on either way.'} onPress={() => router.push(`/task/${x.taskId}`)} last={i === c.cards.length - 1} />
        ))}
      </Rows>
    </Section>
  )
}

const list = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''))

/** The person's own yes or no to search engines, among their details. It is saved with the press: a no has to hold at once. */
export function SearchEngines({ web }: { web: NonNullable<CaseNow['web']> }) {
  const qc = useQueryClient()
  const name = useDependentName()
  const { you, your } = name ? { you: name, your: `${name}'s` } : { you: 'you', your: 'your' }
  const save = useMutation({
    mutationFn: (yes: boolean) => api.saveSearchHints({ webSearch: yes }),
    onSuccess: () => {
      haptics.success()
      for (const queryKey of [queryKeys.hints, queryKeys.dashboard]) void qc.invalidateQueries({ queryKey })
      // Waited for: until the report has the new answer, the old one would show again for a moment.
      return qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
    },
  })
  const answer = save.isPending ? save.variables : web.answer
  const engines = list(web.engines)
  const question = `May we search ${engines} for ${you}?`
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="callout" style={{ fontWeight: '500' }}>
        {question}
      </Text>
      <Segmented label={question} value={answer === null ? '' : answer ? 'yes' : 'no'} options={[{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }]} onChange={(v) => save.mutate(v === 'yes')} />
      <Text variant="caption" tone="muted">
        {answer === null ? 'Not answered, so we do not search there. ' : ''}{web.engines.length > 1 ? 'They' : 'It'} can show {your} listings on sites that do not let us in. We would search for {your} name and, where it helps, {name ? 'their' : 'your'} cities, {name ? 'their' : 'your'} age and the relatives named here. Never for a phone number or an email address. Your answer is saved as soon as you choose.
      </Text>
      {save.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {save.error instanceof Error ? save.error.message : 'Could not save your answer.'}
        </Text>
      ) : null}
    </View>
  )
}
