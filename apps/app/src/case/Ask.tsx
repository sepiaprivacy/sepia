import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { HANDOVER_ANSWERS, LISTING_ANSWERS, type Task } from '@sepia/contracts'
import { api, queryKeys, useTask, type PeopleSearchListing, type PeopleSearchReport } from '../api'
import { Answered } from '../components/dashboard'
import { Disclosure, InformationLink } from '../components/Disclosure'
import { Linked, useOpenLink } from '../components/Linked'
import { Shot } from '../components/SiteProof'
import { Text } from '../components/Text'
import { Actions, Busy, Button, Dashes, Field } from '../components/ui'
import { factRows, fitSaid, handOver, moreAfter, notRead, picture, reasonsSaid, webWords, whoIsIt, type About, type Ask, type BirthDetail } from '../lib/case'
import { haptics } from '../lib/haptics'
import { NATIVE } from '../lib/platform'
import { outbox, Undone, useOutbox } from '../lib/undo'
import { AUDIT_ONLY_NOTE, hasDetails, listingsNote, optionLabel, tooManyMaybes } from '../lib/words'
import { DetailsForm, parseBirthDate } from '../profile/DetailsForm'
import { useDependentName } from '../profile/ProfileProvider'
import { useLayout } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Fold, Heading, Link, type At } from './parts'

export const DRY_RUN_NOTE = 'Test mode: we search and take screenshots, but never submit anything to these sites.'

const said = (e: unknown, otherwise: string) => (e instanceof Error ? e.message : otherwise)

function Wrong({ error, otherwise }: { error: unknown; otherwise: string }) {
  return !error || error instanceof Undone ? null : (
    <Text tone="danger" role="alert">
      {said(error, otherwise)}
    </Text>
  )
}

/** An answer changes the report, the cards on Home, the household's count of them and the progress page. */
const refresh = (qc: QueryClient) => {
  for (const queryKey of [queryKeys.dashboard, queryKeys.household, queryKeys.progress]) void qc.invalidateQueries({ queryKey })
}

/** One thing that needs the person. The next one takes its place. */
export function NeedsYou({ ask, rest, about, report, plans, at, onDone, onLater }: { ask: Ask; /** What comes after it. */ rest: readonly Ask[]; about: About; report: PeopleSearchReport; /** The way to a plan, where a yes sends nothing without one. */ plans: ReactNode; /** On its heading: the reader is put there when it comes up. */ at: At; /** It is answered: what follows from it. */ onDone: (next: string, more?: 'details') => void; /** Ask the others first. Absent: there are none. */ onLater?: () => void }) {
  const site = ask.kind === 'question' || ask.kind === 'detail' ? ask.site : ((ask.kind === 'step' || ask.kind === 'search') && report.sites.find((s) => s.siteId === ask.card.siteId)) || null
  const tail = rest.length ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.lg }}>
      <Text tone="muted">{moreAfter(rest)}</Text>
      {onLater ? <Link label="Skip for now" says={`Skip for now: ${site ? site.name : 'this question'}`} onPress={onLater} /> : null}
    </View>
  ) : null
  return (
    <View style={{ gap: space.lg }}>
      {ask.kind === 'question' ? <Question key={ask.id} ask={ask} about={about} report={report} plans={plans} at={at} onDone={onDone} tail={tail} />
      : ask.kind === 'detail' ? <Detail key={ask.id} ask={ask} about={about} at={at} onDone={onDone} />
      : ask.kind === 'web' ? <Web key={ask.id} ask={ask} at={at} onDone={onDone} />
      : <Card key={ask.id} ask={ask} at={at} site={site?.name ?? 'The site'} onDone={onDone} />}
      {ask.kind === 'question' ? null : tail}
    </View>
  )
}

/** "Yes, that's me" and "Not me" for one listing. On a phone the answer can be taken back for some seconds (lib/undo.ts). */
export function ListingAnswer({ listing, onDone }: { listing: PeopleSearchListing; onDone?: (isMe: boolean) => void }) {
  const qc = useQueryClient()
  const name = useDependentName()
  const [picked, setPicked] = useState<boolean | null>(null)
  const answer = useMutation({
    mutationFn: (isMe: boolean) => outbox.hold(`listing-${listing.id}`, isMe ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no, () => api.confirmListing(listing.id, isMe)),
    onMutate: (isMe) => setPicked(isMe),
    onSuccess: (r, isMe) => {
      haptics.success()
      onDone?.(isMe)
      qc.setQueryData(queryKeys.peopleSearch, r)
      refresh(qc)
    },
    onError: () => setPicked(null),
  })
  const held = useOutbox().answers.get(`listing-${listing.id}`)
  if (NATIVE && held !== undefined) return <Answered id={`listing-${listing.id}`} answer={held} />
  const button = (yes: boolean) => <Button label={optionLabel(yes ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no, name)} variant={yes ? 'primary' : 'secondary'} loading={answer.isPending && picked === yes} disabled={answer.isPending} onPress={() => answer.mutate(yes)} />
  return (
    <>
      <Actions>
        {button(true)}
        {button(false)}
      </Actions>
      <Wrong error={answer.error} otherwise="Could not send your answer." />
    </>
  )
}

/** What a yes leads to, in every kind of install and with every kind of plan. */
export const yesLeadsTo = (x: About): string => (x.auditOnly ? AUDIT_ONLY_NOTE : x.mode === 'dry_run' ? DRY_RUN_NOTE : listingsNote(x.standing, x.name))

/** What the site prints about somebody, beside what the person told us. */
export function Printed({ listing }: { listing: PeopleSearchListing }) {
  const { large } = useLayout()
  const rows = factRows(listing, useDependentName())
  const fits = fitSaid(rows)
  return (
    <View style={{ gap: space.sm }}>
      <View role="list" style={{ gap: space.sm }}>
        {rows.map((r) => (
          <View key={`${r.label}-${r.shown}`} role="listitem" style={{ flexDirection: large ? 'column' : 'row', columnGap: space.lg }}>
            <Text tone="muted" style={large ? undefined : { width: 88 }}>
              {r.label}
            </Text>
            <Text style={large ? undefined : { flex: 1 }}>
              {r.shown}
              {r.says ? <Text tone={r.fits === false ? 'ink' : 'muted'}>, {r.says}</Text> : null}
            </Text>
          </View>
        ))}
      </View>
      {fits ? <Text tone="muted">{fits}</Text> : null}
    </View>
  )
}

/** Name and age as the heading over what the site prints. The age is left to its own line where it is compared. */
export const Who = ({ listing: l, large }: { listing: PeopleSearchListing; large?: boolean }) => <Text style={{ fontWeight: '500', ...(large ? { fontSize: 19, lineHeight: 26 } : null) }}>{[l.name, !l.facts?.some((f) => f.kind === 'age' && f.shown) && l.age].filter(Boolean).join(', ')}</Text>

function Question({ ask: { site, listing: l }, about, report, plans, at, onDone, tail }: { ask: Extract<Ask, { kind: 'question' }>; about: About; report: PeopleSearchReport; plans: ReactNode; at: At; onDone: (next: string, more?: 'details') => void; /** How many come after it. */ tail: ReactNode }) {
  const { wide } = useLayout()
  const open = useOpenLink()
  const hints = useQuery({ queryKey: queryKeys.hints, queryFn: () => api.searchHints() })
  const [adding, setAdding] = useState(false)
  const shot = picture(l, site, about.now)
  const unread = notRead(l, site)
  // Very many people with the name: say what would narrow it down. For the rest, only once they said "Not me".
  const crowd = report.scan?.status === 'running' ? null : tooManyMaybes(report, hints.data, about.name)
  const page = <Link role="link" small label={`See it on ${site.name}`} onPress={() => void open(l.listingUrl)} />
  return (
    <>
      <Heading at={at}>{`Is this ${about.name ?? 'you'} on ${site.name}?`}</Heading>
      <View style={{ flexDirection: wide ? 'row' : 'column', columnGap: space.xxxl, rowGap: space.lg }}>
        <View style={{ flex: wide ? 1 : undefined, gap: space.lg }}>
          <View style={{ gap: space.sm }}>
            <Who listing={l} large />
            <Printed listing={l} />
            {l.facts?.length ? null : <Text tone="muted">{reasonsSaid(l.reasons)}</Text>}
            {unread ? <Text tone="muted">{unread}</Text> : null}
          </View>
          <View style={{ gap: space.sm }}>
            <ListingAnswer listing={l} onDone={(isMe) => onDone('', !isMe && hints.data && !hasDetails(hints.data) ? 'details' : undefined)} />
            <Text variant="callout" tone="muted">
              {yesLeadsTo(about)}
            </Text>
            {plans}
            {tail}
          </View>
        </View>
        <View style={{ flex: wide ? 1 : undefined }}>{shot ? <Shot path={shot.path} label={`${shot.caption} ${whoIsIt(l)}`} caption={shot.of === 'listing' ? undefined : shot.caption} strip={!wide} beside={page} /> : page}</View>
      </View>
      {crowd ? (
        <View style={{ gap: space.xs, maxWidth: 660 }}>
          <Text tone="muted">{crowd}</Text>
          {adding ? <MoreDetails onClose={() => setAdding(false)} /> : <Link label="Add details" onPress={() => setAdding(true)} />}
        </View>
      ) : null}
    </>
  )
}

/** After "Not me": what helps to find the listing that is theirs. */
export function BetterDetails({ name }: { name: string | null }) {
  const [adding, setAdding] = useState(false)
  return (
    <View style={{ maxWidth: 660 }}>
      <Text tone="muted">{`A past city or a relative’s name helps us find the ones that are ${name ? `${name}'s` : 'yours'}.`}</Text>
      {adding ? <MoreDetails onClose={() => setAdding(false)} /> : <Link label="Add a detail" onPress={() => setAdding(true)} />}
    </View>
  )
}

/** All the optional details at once, each with what it is for and who receives it. */
export function MoreDetails({ onClose }: { onClose: () => void }) {
  return (
    <View style={{ gap: space.lg, paddingTop: space.md }}>
      <Text tone="muted">All optional. Under each one: what it is for and who receives it. You find them again in Settings.</Text>
      <DetailsForm onDone={onClose} />
      <InformationLink />
    </View>
  )
}

const DETAIL: Record<BirthDetail, { name: string; label: string; help: string; wrong: string; ok: (v: string) => boolean }> = {
  birthYear: { name: 'birth year', label: 'Birth year', help: 'Four digits.', wrong: 'Four digits, like 1988.', ok: (v) => /^(19|20)\d{2}$/.test(v) },
  birthDate: { name: 'date of birth', label: 'Date of birth', help: 'Month, day and year: MM/DD/YYYY.', wrong: 'Use MM/DD/YYYY, like 03/14/1988.', ok: (v) => !!parseBirthDate(v) },
}

/** The one detail a site insists on, asked for where it holds up a removal. Who receives it is on screen, and the rest of its disclosure one press away. */
function Detail({ ask: { detail, site, taskId }, about, at, onDone }: { ask: Extract<Ask, { kind: 'detail' }>; about: About; at: At; onDone: (next: string) => void }) {
  const qc = useQueryClient()
  const open = useOpenLink()
  const [value, setValue] = useState('')
  const [tried, setTried] = useState(false)
  const d = DETAIL[detail]
  const ok = d.ok(value.trim())
  const whose = about.name ? `${about.name}'s` : 'your'
  const plan = about.standing.noPlan ? ' once you have a plan' : ''
  const save = useMutation({
    mutationFn: () => {
      const iso = detail === 'birthDate' ? parseBirthDate(value.trim())! : null
      return api.saveSearchHints(iso ? { birthDate: iso, birthYear: Number(iso.slice(0, 4)) } : { birthYear: Number(value.trim()) })
    },
    onSuccess: async () => {
      haptics.success()
      void qc.invalidateQueries({ queryKey: queryKeys.hints })
      refresh(qc)
      await qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      onDone(site ? `Saved. The removal from ${site.name} goes on with it${plan}.` : 'Saved.')
    },
  })
  const did = useMutation({
    mutationFn: () => api.resolveTask(taskId!, LISTING_ANSWERS.done),
    onSuccess: async () => {
      haptics.success()
      refresh(qc)
      await qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      onDone(`Noted. We check whether the ${site?.name ?? ''} listing is gone.`)
    },
  })
  const page = site?.optOutUrl && /^https:/.test(site.optOutUrl) ? site.optOutUrl : null
  const submit = () => (ok ? save.isPending || save.mutate() : setTried(true))
  return (
    <View style={{ gap: space.lg, maxWidth: 660 }}>
      <Heading at={at}>{site ? `${site.name} needs ${whose} ${d.name} to remove ${about.name ?? 'you'}` : `Add ${whose} ${d.name}`}</Heading>
      <View style={{ gap: space.sm }}>
        <Field label={d.label} value={value} onChangeText={setValue} help={d.help} maxLength={detail === 'birthYear' ? 4 : 10} keyboardType={detail === 'birthYear' ? 'number-pad' : 'numbers-and-punctuation'} error={tried && !ok ? d.wrong : null} onSubmitEditing={submit} />
        <Disclosure field={detail} />
      </View>
      <Button label="Save" loading={save.isPending} onPress={submit} style={{ alignSelf: 'flex-start' }} />
      {/* They may ask the site themselves, and can come back days later to say so. */}
      {site && (page || taskId) ? (
        <Fold label={`I would rather ask ${site.name} myself`} quiet>
          <Actions>
            {page ? <Button label={`Open ${site.name}`} variant="secondary" onPress={() => void open(page)} /> : null}
            {taskId ? <Button label="I asked them" variant="secondary" loading={did.isPending} onPress={() => did.mutate()} /> : null}
          </Actions>
        </Fold>
      ) : null}
      <Wrong error={save.error ?? did.error} otherwise="Could not save." />
    </View>
  )
}

/** The person's own yes or no to search engines. It is saved with the press: a no has to hold at once. */
export function useWebAnswer(onDone?: (yes: boolean) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (yes: boolean) => api.saveSearchHints({ webSearch: yes }),
    onSuccess: async (_r, yes) => {
      haptics.success()
      void qc.invalidateQueries({ queryKey: queryKeys.hints })
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      // Waited for: until the report has the new answer, the old one would show again for a moment.
      await qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      onDone?.(yes)
    },
  })
}

function Web({ ask: { web }, at, onDone }: { ask: Extract<Ask, { kind: 'web' }>; at: At; onDone: (next: string) => void }) {
  const words = webWords(web, useDependentName())
  const save = useWebAnswer((yes) => onDone(yes ? 'We search there a few times and show you what we find.' : 'We do not search there. Everything else goes on.'))
  return (
    <View style={{ gap: space.lg, maxWidth: 660 }}>
      <Heading at={at}>{words.question}</Heading>
      <Text>{words.text}</Text>
      <Actions>
        <Button label="Yes, search there" loading={save.isPending && save.variables} disabled={save.isPending} onPress={() => save.mutate(true)} />
        <Button label="No" variant="secondary" loading={save.isPending && !save.variables} disabled={save.isPending} onPress={() => save.mutate(false)} />
      </Actions>
      <Text variant="callout" tone="muted">
        If you say no, we do not search there. No answer counts as no. You can change this in Settings.
      </Text>
      <Wrong error={save.error} otherwise="Could not save your answer." />
    </View>
  )
}

/** A card of the case, loaded when its turn comes: what to type is made for it then and kept nowhere. */
function Card({ ask, site, at, onDone }: { ask: Extract<Ask, { kind: 'step' | 'search' }>; site: string; at: At; onDone: (next: string) => void }) {
  const q = useTask(ask.card.taskId)
  return (
    <View style={{ gap: space.lg, maxWidth: 660 }}>
      <Heading at={at}>{ask.card.title}</Heading>
      {q.data ? <HandOver task={q.data} how={handOver({ kind: ask.kind === 'search' ? 'search' : q.data.handover ? 'form' : 'other' }, site)} onDone={(r) => onDone(r.next)} /> : q.error ? <Wrong error={q.error} otherwise="Could not load this." /> : <Busy label="Loading" />}
    </View>
  )
}

/**
 * A step only the person's own browser can take: what to do in one line, one button that opens the page, and one place to
 * hand in what they found or to say that it is done. The card's reason and what each answer leads to are one press away.
 */
export function HandOver({ task, how, onDone }: { task: Task; /** The instruction in short. Null: the card's own text is the instruction. */ how: string | null; onDone: (r: { answer: string | null; next: string }) => void }) {
  const qc = useQueryClient()
  const openLink = useOpenLink()
  const name = useDependentName()
  const { wide, large } = useLayout()
  // Until the page was opened, the answers are quiet: there is nothing to say yet. They stay in reach for who comes back later.
  const [opened, setOpened] = useState(false)
  const [found, setFound] = useState(false)
  const [url, setUrl] = useState('')
  const h = task.handover
  const settled = async (r: { answer: string | null; next: string }) => {
    haptics.success()
    refresh(qc)
    await qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
    onDone(r)
    void qc.invalidateQueries({ queryKey: queryKeys.task(task.id) })
  }
  const resolve = useMutation({
    mutationFn: (answer: string) => outbox.hold(task.id, answer, () => api.resolveTask(task.id, answer)),
    onSuccess: (_t, answer) => settled({ answer, next: task.outcomes?.[answer] ?? 'We take it from here.' }),
  })
  const paste = useMutation({
    mutationFn: () => api.pasteListing(task.id, url.trim()),
    onSuccess: () => settled({ answer: null, next: 'Thank you. We check that page. If it may be you, we ask you before anything is sent.' }),
  })
  const held = useOutbox().answers.get(task.id)
  const busy = resolve.isPending || paste.isPending
  if (task.status !== 'open') return <Text tone="muted">This was answered already. Nothing more is needed here.</Text>
  if (NATIVE && held !== undefined) return <Answered id={task.id} answer={held} />
  const filled = url.trim().length >= 8
  const says = (o: string) => (o === LISTING_ANSWERS.done && h?.values.length ? 'I sent it' : o === HANDOVER_ANSWERS.nothing ? 'I did not find myself' : optionLabel(o, name))
  const ready = opened || !(task.link || task.messageId)
  const answerTo = (label: string, onPress: () => void, o?: string) =>
    ready && o !== HANDOVER_ANSWERS.skip ? <Button key={label} label={label} variant="secondary" loading={!!o && resolve.isPending && resolve.variables === o} disabled={busy} onPress={onPress} /> : <Link key={label} label={label} quiet onPress={() => (busy ? undefined : onPress())} style={{ marginRight: space.lg }} />
  return (
    <>
      {how ? <Text>{how}</Text> : <Linked text={task.body} variant="body" />}
      {task.link ? <Button label={task.link.label} variant={opened ? 'secondary' : 'primary'} onPress={() => void openLink(task.link!.url).then(() => setOpened(true))} style={{ alignSelf: 'flex-start' }} /> : task.messageId ? <Button label="Read the email" onPress={() => router.push(`/message/${task.messageId}`)} style={{ alignSelf: 'flex-start' }} /> : null}
      {h?.values.length ? (
        <View role="list" accessibilityLabel="What to type. Nothing more than this" style={{ gap: space.sm }}>
          {h.values.map((v) => (
            <View key={v.label} role="listitem" style={{ flexDirection: large ? 'column' : 'row', columnGap: space.lg }}>
              <Text tone="muted" style={large ? undefined : { width: wide ? 184 : 104 }}>
                {v.label}
              </Text>
              <Text selectable style={large ? undefined : { flex: 1 }}>
                {v.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {h?.paste && found ? (
        <View style={{ gap: space.md }}>
          <Field label="Paste the page address here" value={url} onChangeText={setUrl} help={`It starts with https://www.${h.paste.domain}/`} autoCapitalize="none" autoCorrect={false} inputMode="url" onSubmitEditing={() => (!filled || busy ? undefined : paste.mutate())} />
          <Button label="Check this page" loading={paste.isPending} disabled={!filled || busy} onPress={() => paste.mutate()} style={{ alignSelf: 'flex-start' }} />
          <Wrong error={paste.error} otherwise="Could not send the address. Try again." />
        </View>
      ) : null}
      <Actions>
        {h?.paste && !found ? answerTo('I found myself', () => setFound(true)) : null}
        {task.options.map((o) => answerTo(says(o), () => resolve.mutate(o), o))}
      </Actions>
      <Wrong error={resolve.error} otherwise="Could not send your answer. Try again." />
      <Fold label={how ? 'Why can’t you do this for me?' : 'What happens next'} quiet>
        <View style={{ gap: space.md }}>
          {how ? <Linked text={task.body} variant="body" tone="muted" /> : null}
          <Dashes items={task.options.flatMap((o) => (task.outcomes?.[o] ? [`${says(o)}: ${task.outcomes[o]}`] : []))} />
          {(h?.links ?? []).map((l) => (
            <Link key={l.url} role="link" label={l.label} onPress={() => void openLink(l.url)} />
          ))}
        </View>
      </Fold>
    </>
  )
}
