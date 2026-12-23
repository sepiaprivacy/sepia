import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { ApiImage } from '../../src/components/ApiImage'
import { Stack, useLocalSearchParams } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { LAWS, REPLY_WORDS } from '@sepia/core'
import type { FormOutcome } from '@sepia/contracts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useRequestDetail, type RequestDetail } from '../../src/api'
import { MOCK_SCREENSHOT } from '../../src/api/mock'
import { useConfirm } from '../../src/components/Confirm'
import { TaskCard } from '../../src/components/dashboard'
import { Linked, LinkRow } from '../../src/components/Linked'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Card, Chip, ErrorState, Loading, Pill, SectionTitle } from '../../src/components/ui'
import { haptics } from '../../src/lib/haptics'

import { dueDate, longDate, relative, shortDate, time } from '../../src/lib/format'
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
  const { wide } = useLayout()
  const d = q.data
  return (
    <>
      <Stack.Screen options={{ title: d?.request.broker ?? '' }} />
      {q.isPending ? (
        <Loading label="Loading request" />
      ) : (
        <Screen onRefresh={() => q.refetch()} width="wide" topInset={false}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              <Header d={d} />
              <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.xl, alignItems: 'flex-start' }}>
                <View style={{ flex: wide ? 1.4 : undefined, width: wide ? undefined : '100%', gap: space.xl }}>
                  <Messages d={d} />
                  {d.formRuns.length ? <FormRuns d={d} /> : null}
                </View>
                <View style={{ flex: wide ? 1 : undefined, width: wide ? undefined : '100%' }}>
                  <Timeline d={d} />
                </View>
              </View>
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}

/** What a state means for the person, in a sentence, so the page says what happens next. */
function nextStep(d: RequestDetail): string {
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
      return 'A card below asks you about this request.'
    case 'unreachable':
      return 'The address on the registry does not accept mail and the company has no web form we could use. Nothing more can be sent to it.'
    case 'escalated':
      return 'The broker refused, or did not complete the request after Sepia followed up. Nothing has been filed anywhere. You can file a complaint yourself, with the packet Sepia prepares.'
    case 'queued':
      return 'Written and waiting its turn. Letters go out in daily batches.'
    default:
      return 'Nothing more is sent to this company.'
  }
}

function Header({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  const r = d.request
  const law = r.jurisdiction ? LAWS[r.jurisdiction] : undefined
  const binding = r.binding !== false
  const info: [string, string, boolean?][] = [
    ['Sent', r.sentAt ? longDate(r.sentAt) : 'Not yet'],
    [binding ? 'Answer due' : 'Asked to answer by', r.dueAt ? `${dueDate(r.dueAt)} (${relative(r.dueAt)})` : '—', r.overdue],
    ['Basis', law ? (binding ? `${law.short} · ${law.place}` : `A request: no privacy law on file for ${r.jurisdiction === 'us-other' ? 'this state' : law.place}`) : r.law],
    ['Follow-up', ['First letter', 'Reminder sent', 'Final notice sent'][r.escalation] ?? '—'],
  ]
  return (
    <View style={{ gap: space.lg }}>
      <View style={{ gap: space.sm }}>
        <Text variant="title">{r.broker}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' }}>
          <Pill group={r.group} label={r.label} />
          <Chip label={r.channel === 'form' ? 'Web form' : 'Email'} icon={r.channel === 'form' ? 'browsers-outline' : 'mail-outline'} />
          {r.site ? <Chip label={r.site} icon="globe-outline" /> : null}
          <Chip label={r.ref} icon="pricetag-outline" />
        </View>
        <Text tone="muted">{nextStep(d)}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        {info.map(([k, v, warn]) => (
          <View key={k} style={{ flexGrow: 1, flexBasis: 150, backgroundColor: c.sunken, borderRadius: radius.md, padding: space.md }}>
            <Text variant="caption" tone="muted">
              {k}
            </Text>
            <Text variant="bodyStrong" color={warn ? c.danger : undefined}>
              {v}
            </Text>
          </View>
        ))}
      </View>
      {d.tasks?.length ? (
        <View>
          <SectionTitle title="Needs you" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
            {d.tasks.map((t) => (
              <TaskCard key={t.id} task={t} />
            ))}
          </View>
        </View>
      ) : null}
      {(r.standing ?? '') === 'escalated' && r.regulator && /^https:/.test(r.regulator.url) ? (
        <Card style={{ gap: space.md }}>
          <Text variant="bodyStrong">If you want to complain</Text>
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
          <LinkRow label={`${r.regulator.name}: file a complaint`} url={r.regulator.url} />
        </Card>
      ) : null}
      {Object.keys(d.answers ?? {}).length ? (
        <Card style={{ gap: space.md }}>
          <Text variant="bodyStrong">Did {r.broker} answer you some other way?</Text>
          <Text variant="callout" tone="muted">
            A broker sometimes answers by post, by phone or to your own inbox. Record what it said and Sepia stops waiting for it. Recording sends nothing to the broker.
          </Text>
          <RecordAnswer d={d} />
        </Card>
      ) : null}
    </View>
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
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        <Button size="sm" icon="document-text-outline" label="Open the packet" loading={open.isPending} onPress={() => open.mutate()} />
        <Button size="sm" variant="secondary" label="I filed it" loading={filed.isPending} disabled={filed.isPending} onPress={() => void askFiled()} />
      </View>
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
      {offered.map(([answer, what]) => (
        <View key={answer} style={{ gap: 4 }}>
          <Button label={answer} variant="secondary" size="sm" loading={record.isPending && record.variables === answer} disabled={record.isPending} onPress={() => void ask(answer, what)} style={{ alignSelf: 'flex-start' }} />
          <Text variant="caption" tone="muted">
            {what}
          </Text>
        </View>
      ))}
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
    <View>
      <SectionTitle title="Letters and replies" note={d.messages.length ? `${d.messages.length} message${d.messages.length > 1 ? 's' : ''}` : undefined} />
      {d.messages.length === 0 ? (
        <Card>
          <Text tone="muted">{d.request.channel === 'form' ? 'This broker takes requests through its web form only. The attempts are below.' : 'Nothing sent yet. This letter is queued.'}</Text>
        </Card>
      ) : (
        <View style={{ gap: space.md }}>
          {d.messages.map((m, i) => (
            <Message key={m.id} m={m} initiallyOpen={i === d.messages.length - 1} />
          ))}
        </View>
      )}
    </View>
  )
}

function Message({ m, initiallyOpen }: { m: RequestDetail['messages'][number]; initiallyOpen: boolean }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(initiallyOpen)
  const out = m.direction === 'out'
  return (
    <Card padded={false} style={{ overflow: 'hidden', borderLeftWidth: 3, borderLeftColor: out ? c.brand : c.group.waiting }}>
      <Pressable role="button" aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ padding: space.lg, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Ionicons name={out ? 'arrow-up-circle' : 'arrow-down-circle'} size={18} color={out ? c.brand : c.group.waiting} />
          <Text variant="caption" tone="muted" style={{ flex: 1 }}>
            {out ? 'Sent by your agent' : `From ${m.from}`} · {shortDate(m.at)} {time(m.at)}
          </Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={c.faint} />
        </View>
        <Text variant="bodyStrong" numberOfLines={open ? undefined : 1}>
          {m.subject}
        </Text>
        {m.unverified ? <Chip tone="warn" label="Not verified. Your agent did not act on it." icon="alert-circle-outline" /> : null}
        {m.held ? <Chip tone="warn" label="Waiting: Sepia is checking this sender" icon="hourglass-outline" /> : null}
        {m.classifiedAs ? <Chip label={`Your agent read this as: ${REPLY_WORDS[m.classifiedAs]}`} icon="reader-outline" /> : null}
        {m.classifiedAs && m.quote ? (
          <Text variant="caption" tone="muted">
            Because it says: “{m.quote}”
          </Text>
        ) : null}
      </Pressable>
      {open ? (
        <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.sm }}>
          <Text variant="caption" tone="faint">
            From {m.from} to {m.to}
          </Text>
          <View style={{ backgroundColor: c.sunken, borderRadius: radius.md, padding: space.md }}>
            <Linked text={m.text} />
          </View>
        </View>
      ) : null}
    </Card>
  )
}

function FormRuns({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  return (
    <View>
      <SectionTitle title="Web form attempts" note="Each try, what happened, and the screenshot your agent kept" />
      <View style={{ gap: space.md }}>
        {d.formRuns.map((f) => (
          <Card key={f.id} style={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Chip label={OUTCOME[f.outcome].label} tone={OUTCOME[f.outcome].tone} />
              <Text variant="caption" tone="muted">
                {shortDate(f.at)} {time(f.at)}
              </Text>
            </View>
            <Linked text={f.notes} tone="muted" />
            {f.screenshotUrl ? (
              <View style={{ borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
                <ApiImage path={f.screenshotUrl} fallback={f.screenshotUrl === MOCK_SCREENSHOT ? MOCK_IMAGE : undefined} style={{ width: "100%", aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={`Screenshot of ${d.request.broker}'s confirmation page`} />
              </View>
            ) : null}
          </Card>
        ))}
      </View>
    </View>
  )
}

function Timeline({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  return (
    <View>
      <SectionTitle title="Timeline" />
      <Card>
        {d.timeline.length === 0 ? (
          <Text tone="muted">Nothing yet.</Text>
        ) : (
          <View style={{ gap: 0 }}>
            {d.timeline.map((e, i) => {
              const last = i === d.timeline.length - 1
              return (
                <View key={e.id} style={{ flexDirection: 'row', gap: space.md }}>
                  <View style={{ alignItems: 'center', width: 12 }}>
                    <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 5, backgroundColor: last ? c.brand : c.line, borderWidth: 2, borderColor: c.surface }} />
                    {!last ? <View style={{ flex: 1, width: 2, backgroundColor: c.line }} /> : null}
                  </View>
                  <View style={{ flex: 1, paddingBottom: last ? 0 : space.lg }}>
                    <Text variant="caption" tone="faint">
                      {shortDate(e.at)} · {time(e.at)}
                    </Text>
                    <Text variant="callout">{e.summary}</Text>
                  </View>
                </View>
              )
            })}
          </View>
        )}
      </Card>
    </View>
  )
}
