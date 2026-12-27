import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { LAWS, REPLY_WORDS } from '@sepia/core'
import type { FormOutcome } from '@sepia/contracts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useRequestDetail, type Dashboard, type RequestDetail } from '../../src/api'
import { useStanding } from '../../src/billing/useStanding'
import { MOCK_SCREENSHOT } from '../../src/api/mock'
import { ApiImage } from '../../src/components/ApiImage'
import { useConfirm } from '../../src/components/Confirm'
import { TaskCard } from '../../src/components/dashboard'
import { Linked, LinkRow } from '../../src/components/Linked'
import { Screen } from '../../src/components/Screen'
import { Sheet } from '../../src/components/Sheet'
import { Text } from '../../src/components/Text'
import { Actions, Busy, Button, Chip, ErrorState, Facts, Loading, Meta, Pill, Row, Rows, Section } from '../../src/components/ui'
import { haptics } from '../../src/lib/haptics'
import { brandName, dueDate, longDate, relative, shortDate, time } from '../../src/lib/format'
import { NATIVE } from '../../src/lib/platform'
import { queuedLine, type Standing } from '../../src/lib/words'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { radius, space } from '../../src/theme/tokens'

const OUTCOME: Record<FormOutcome, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  submitted: { label: 'Submitted', tone: 'good' },
  unconfirmed: { label: 'May have been sent, not confirmed', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'warn' },
  needs_id: { label: 'Wanted an ID: refused', tone: 'warn' },
  captcha_failed: { label: 'Stopped by a human check', tone: 'bad' },
  not_found: { label: 'Form not found', tone: 'bad' },
  failed: { label: 'Failed', tone: 'bad' },
  unavailable: { label: 'Our browser was not available', tone: 'warn' },
}

/** The mock's stand-in confirmation screenshot (real ones come from the API through ApiImage). */
const MOCK_IMAGE = require('../../assets/mock/form-confirmation.png')

export default function RequestScreen() {
  const { ref } = useLocalSearchParams<{ ref: string }>()
  const q = useRequestDetail(ref ?? '')
  const d = q.data
  // On a phone the page opens with what the list already said, so there is something to read while the letters load.
  const qc = useQueryClient()
  const listed = NATIVE && q.isPending ? qc.getQueryData<Dashboard>(queryKeys.dashboard)?.requests.find((r) => r.ref === ref) : undefined
  return (
    <>
      <Stack.Screen options={{ title: d?.request.broker ?? listed?.broker ?? '' }} />
      {listed ? (
        <Screen width="column" topInset={false}>
          <View style={{ gap: space.md }}>
            <Text variant="title">{listed.broker}</Text>
            <Pill group={listed.group} label={listed.label} />
          </View>
          <Busy label="Loading the letters and replies" />
        </Screen>
      ) : q.isPending ? (
        <Loading label="Loading request" />
      ) : (
        <Screen onRefresh={() => q.refetch()} width="column" topInset={false}>
          {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              <Header d={d} />
              {d.tasks?.length ? (
                <Section title="Needs you" stacked>
                  <View style={{ marginTop: -space.xs }}>
                    {d.tasks.map((t, i) => (
                      <TaskCard key={t.id} task={t} last={i === d.tasks!.length - 1} />
                    ))}
                  </View>
                </Section>
              ) : null}
              <Complaint d={d} />
              <Messages d={d} />
              {d.formRuns.length ? <FormRuns d={d} /> : null}
              <Timeline d={d} />
              {Object.keys(d.answers ?? {}).length ? (
                <Section title={`Did ${brandName(d.request.broker)} answer you some other way?`} note="A broker sometimes answers by mail, by phone or to your own inbox. Record what it said and Sepia stops waiting for it. Recording sends nothing to the broker.">
                  <RecordAnswer d={d} />
                </Section>
              ) : null}
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}

/** What a state means for the person, in a sentence, so the page says what happens next. */
function nextStep(d: RequestDetail, standing: Standing): string {
  const r = d.request
  const binding = r.binding !== false
  switch (r.standing ?? r.group) {
    case 'deleted':
      return 'The broker confirmed in writing that it deleted your data. Its reply is below.'
    case 'no_record':
      return 'The broker says it holds no data on you. Nothing was deleted, because there was nothing to delete.'
    case 'opted_out':
      return 'The broker opted you out of selling or sharing your data, but did not confirm deleting it.'
    case 'waiting':
      // A reply is here, from an address not seen for this company before. It counts once Sepia has checked the address.
      if (d.messages.some((m) => m.held)) return 'A reply came from an address not seen for this company before. Sepia checks the address before the reply counts. You do not need to do anything.'
      return r.overdue
        ? binding
          ? 'The date an answer was due has passed. Your agent sends a reminder.'
          : 'No answer yet. Your agent asks once more. Where no law requires an answer, a broker may stay silent.'
        : 'Sent. Your agent reads the answer when it comes and you do not need to do anything.'
    case 'with_sepia':
      return 'Your agent has the next step. It tries again by itself if it does not work the first time.'
    case 'needs_you':
      return 'A question below is about this request.'
    case 'unreachable':
      return 'The address on the registry does not accept mail and the company has no web form we could use. Nothing more can be sent to it.'
    case 'escalated':
      return 'The broker refused, or did not complete the request after Sepia followed up. Nothing has been filed anywhere. You can file a complaint yourself, with the packet Sepia prepares.'
    case 'queued':
      return queuedLine(standing)
    default:
      return 'Nothing more is sent to this company.'
  }
}

function Header({ d }: { d: RequestDetail }) {
  const standing = useStanding()
  const { wide } = useLayout()
  const r = d.request
  const law = r.jurisdiction ? LAWS[r.jurisdiction] : undefined
  const binding = r.binding !== false
  return (
    <View style={{ gap: space.xl }}>
      <View style={{ gap: space.md }}>
        <Text variant={wide ? 'display' : 'title'}>{r.broker}</Text>
        <Pill group={r.group} label={r.label} />
        <Text tone="muted" style={{ maxWidth: 560 }}>
          {nextStep(d, standing)}
        </Text>
        <Meta items={[r.channel === 'form' ? 'Web form' : 'Email', r.site]} reference={r.ref} />
      </View>
      <Section title="The request">
        <View style={{ marginTop: -10 }}>
          <Facts
            items={[
              { k: 'Sent', v: r.sentAt ? longDate(r.sentAt) : 'Not yet' },
              { k: binding ? 'Answer due' : 'Asked to answer by', v: r.dueAt ? `${dueDate(r.dueAt)} (${relative(r.dueAt)})` : 'No date', tone: r.overdue ? 'danger' : undefined },
              { k: 'Basis', v: law ? (binding ? `${law.short} · ${law.place}` : `A request: no privacy law on file for ${r.jurisdiction === 'us-other' ? 'this state' : law.place}`) : r.law },
              { k: 'Follow-up', v: ['First letter', 'Reminder sent', 'Final notice sent'][r.escalation] ?? 'None' },
            ]}
          />
        </View>
      </Section>
    </View>
  )
}

/** A refused request: the packet, and the regulator's own page. Sepia never files. */
function Complaint({ d }: { d: RequestDetail }) {
  const r = d.request
  if ((r.standing ?? '') !== 'escalated' || !r.regulator || !/^https:/.test(r.regulator.url)) return null
  return (
    <Section title="If you want to complain">
      {d.complaint ? (
        <>
          <Text variant="callout" tone="muted">
            This request is in your complaint packet for the {r.regulator.name}: one file with who each broker is, each letter with its date, the delivery records and each reply. You file it yourself. Sepia never files in your name. Open the packet here, file it on the regulator's page, then say so. Your data export holds the packet too.
          </Text>
          <Packet id={d.complaint.id} companies={d.complaint.companies} requestRef={r.ref} />
        </>
      ) : (
        <Text variant="callout" tone="muted">
          Sepia is putting this request into a complaint packet for the {r.regulator.name}. It appears here when it is ready. You file it yourself. Sepia never files in your name.
        </Text>
      )}
      <LinkRow label={`${r.regulator.name}: file a complaint`} url={r.regulator.url} last />
    </Section>
  )
}

/**
 * The complaint packet this request is in: open it, and say when it was filed. The card on Home offers the same, but
 * that card can be hidden for weeks ("Not now"), so the packet is always reachable from here.
 */
function Packet({ id, companies, requestRef }: { id: string; companies: number; requestRef: string }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const open = useMutation({ mutationFn: () => api.complaintDocument(id) })
  const filed = useMutation({
    mutationFn: () => api.complaintFiled(id),
    onSuccess: () => {
      haptics.success()
      void qc.invalidateQueries({ queryKey: queryKeys.request(requestRef) })
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
    },
  })
  const askFiled = async () => {
    const all = companies === 1 ? 'This request closes' : `All ${companies} requests in the packet close`
    if (await confirm({ title: 'You filed the complaint?', message: `${all} as "complaint filed". Sepia sends nothing to the regulator. You cannot change this afterwards.`, confirmLabel: 'I filed it' })) filed.mutate()
  }
  const error = open.error ?? filed.error
  return (
    <View style={{ gap: space.sm }}>
      <Actions>
        <Button size="sm" label="Open the packet" loading={open.isPending} onPress={() => open.mutate()} />
        <Button size="sm" variant="secondary" label="I filed it" loading={filed.isPending} disabled={filed.isPending} onPress={() => void askFiled()} />
      </Actions>
      {error ? (
        <Text variant="caption" tone="danger" role="alert">
          {error instanceof Error ? error.message : 'That did not work. Try again.'}
        </Text>
      ) : null}
    </View>
  )
}

/**
 * The answers the API offers for this request (RequestDetail.answers), each with what follows. Recording is final, so
 * it asks first.
 */
function RecordAnswer({ d }: { d: RequestDetail }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const ref = d.request.ref
  const record = useMutation({
    mutationFn: (answer: string) => api.requestAnswer(ref, answer),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.request(ref), next)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
    },
  })
  const offered = Object.entries(d.answers ?? {})
  if (!offered.length) return null
  const ask = async (answer: string, what: string) => {
    if (await confirm({ title: answer, message: `${what} You cannot change this afterwards.`, confirmLabel: 'Record it' })) record.mutate(answer)
  }
  return (
    <View style={{ gap: space.md }}>
      <Rows>
        {offered.map(([answer, what], i) => (
          <Row key={answer} role="button" label={answer} detail={what} value={record.isPending && record.variables === answer ? 'Recording' : 'Record'} onPress={() => (record.isPending ? undefined : void ask(answer, what))} last={i === offered.length - 1} />
        ))}
      </Rows>
      {record.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {record.error instanceof Error ? record.error.message : 'Could not record it. Try again.'}
        </Text>
      ) : null}
    </View>
  )
}

function Messages({ d }: { d: RequestDetail }) {
  return (
    <Section title="Letters and replies" note={d.messages.length ? `${d.messages.length} message${d.messages.length > 1 ? 's' : ''}` : undefined}>
      {d.messages.length === 0 ? (
        <Text tone="muted">{d.request.channel === 'form' ? 'This broker takes requests through its web form only. The attempts are below.' : 'Nothing sent yet. This letter is queued.'}</Text>
      ) : (
        <Rows>
          {d.messages.map((m, i) => (
            <Message key={m.id} m={m} initiallyOpen={i === d.messages.length - 1} last={i === d.messages.length - 1} />
          ))}
        </Rows>
      )}
    </Section>
  )
}

function Message({ m, initiallyOpen, last }: { m: RequestDetail['messages'][number]; initiallyOpen: boolean; last: boolean }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(initiallyOpen)
  const out = m.direction === 'out'
  return (
    <View style={{ borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, paddingVertical: space.md, gap: space.md }}>
      <Pressable role="button" aria-expanded={open} accessibilityState={{ expanded: open }} accessibilityLabel={NATIVE ? `${out ? 'Sent by your agent' : 'Received'}, ${shortDate(m.at)}. ${m.subject}${m.unverified ? '. Not verified' : ''}` : undefined} onPress={() => setOpen(!open)} style={{ gap: space.xs }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.lg }}>
          <Text variant="micro" tone="muted" style={{ flex: 1 }}>
            {out ? 'Sent by your agent' : 'Received'} · {shortDate(m.at)} {time(m.at)}
          </Text>
          <Text variant="micro">{open ? 'Hide' : 'Read'}</Text>
        </View>
        <Text variant="bodyStrong" numberOfLines={open ? undefined : 1}>
          {m.subject}
        </Text>
        {m.unverified ? <Chip tone="warn" label="Not verified. Your agent did not act on it." /> : null}
        {m.held ? <Chip tone="warn" label="Waiting: Sepia is checking this sender" /> : null}
        {m.classifiedAs ? (
          <Text variant="caption" tone="muted">
            Your agent read this as: {REPLY_WORDS[m.classifiedAs]}.{m.quote ? ` Because it says: “${m.quote}”` : ''}
          </Text>
        ) : null}
      </Pressable>
      {open ? (
        <View style={{ gap: space.sm }}>
          <Text variant="caption" tone="muted" selectable>
            From {m.from} to {m.to}
          </Text>
          <Sheet padded>
            <Linked text={m.text} />
          </Sheet>
        </View>
      ) : null}
    </View>
  )
}

function FormRuns({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  return (
    <Section title="Web form attempts" note="Each try, what happened, and the screenshot your agent kept.">
      <View style={{ gap: space.xl }}>
        {d.formRuns.map((f) => (
          <View key={f.id} style={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.lg }}>
              <Chip label={OUTCOME[f.outcome].label} tone={OUTCOME[f.outcome].tone} />
              <Text variant="micro" tone="muted">
                {shortDate(f.at)} {time(f.at)}
              </Text>
            </View>
            <Linked text={f.notes} tone="muted" />
            {f.screenshotUrl ? (
              <View style={{ borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
                <ApiImage path={f.screenshotUrl} fallback={f.screenshotUrl === MOCK_SCREENSHOT ? MOCK_IMAGE : undefined} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={`Screenshot of ${d.request.broker}'s confirmation page`} />
              </View>
            ) : null}
          </View>
        ))}
      </View>
    </Section>
  )
}

function Timeline({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <Section title="Timeline">
      {d.timeline.length === 0 ? (
        <Text tone="muted">Nothing yet.</Text>
      ) : (
        <Rows>
          {d.timeline.map((e, i) => (
            <View key={e.id} style={{ flexDirection: large ? 'column' : 'row', gap: large ? space.xs : space.md, paddingVertical: space.md, borderBottomWidth: i === d.timeline.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
              <Text variant="micro" tone="muted" style={large ? undefined : { width: 128, lineHeight: 22 }}>
                {shortDate(e.at)} {time(e.at)}
              </Text>
              <Text variant="callout" style={large ? undefined : { flex: 1 }}>
                {e.summary}
              </Text>
            </View>
          ))}
        </Rows>
      )}
    </Section>
  )
}
