import { useState } from 'react'
import { Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useAsks, useRefresh, useRequestReport, type Dashboard } from '../../src/api'
import { AfterSaid, type After } from '../../src/asks/After'
import { Question } from '../../src/asks/Question'
import { useAuthGate } from '../../src/auth/guard'
import { useConfirm } from '../../src/components/Confirm'
import { useOpenLink } from '../../src/components/Linked'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, Button, ErrorState, Link, Row, Rows, Section } from '../../src/components/ui'
import { Wrong } from '../../src/frame/Answered'
import { SaveFile } from '../../src/frame/SaveFile'
import { Cap, ProofSheet } from '../../src/frame/sheets'
import { Statement, Statements } from '../../src/frame/Statement'
import { brandName, time } from '../../src/lib/format'
import { haptics } from '../../src/lib/haptics'
import { Day, shortDay } from '../../src/lib/say'
import { View } from 'react-native'
import type { RequestReport } from '@sepia/contracts'

/** One company, from the first letter to the end: what it says, what that rests on, and every letter, reply and form behind it. */
export default function RequestScreen() {
  const gate = useAuthGate()
  const { ref } = useLocalSearchParams<{ ref: string }>()
  const q = useRequestReport(gate ? '' : (ref ?? ''))
  // The page opens with the name the list already said, so there is something to read while the letters load.
  const listed = useQueryClient().getQueryData<Dashboard>(queryKeys.dashboard)?.requests.find((r) => r.ref === ref)
  if (gate) return gate
  const d = q.data
  const called = d?.request.broker ?? listed?.broker
  if (!d) {
    return (
      <>
        <Stack.Screen options={{ title: called ? brandName(called) : '' }} />
        <Screen deep title={q.error ? undefined : called ? `${brandName(called)}.` : 'One moment.'} lead={q.error ? undefined : called ? 'One moment. The letters are on their way.' : undefined}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        </Screen>
      </>
    )
  }
  const last = [...d.steps].reverse().find((s) => s.proof)
  return (
    <>
      <Stack.Screen options={{ title: brandName(d.request.broker) }} />
      <Screen
        deep
        title={d.said[0]}
        lead={
          <View style={{ gap: 12 }}>
            {[d.said[1], ...d.facts].filter(Boolean).map((x) => (
              <Text key={x} tone="muted" selectable>
                {x}
              </Text>
            ))}
          </View>
        }
        first={last?.id ?? null}
        opened
        proof={(id) => {
          const s = d.steps.find((x) => x.id === id)
          return s?.proof ? (
            <>
              <Cap title={s.proof.type === 'reply' ? 'Its answer' : s.proof.type === 'letter' ? 'Our letter' : s.title}>{`${Day(s.at)}, ${time(s.at)}`}</Cap>
              <ProofSheet proof={s.proof} at={s.at} />
            </>
          ) : null
        }}
        onRefresh={() => q.refetch()}
      >
        <Waiting taskIds={d.taskIds} />
        <Section title="What happened">
          {d.steps.length ? (
            <Statements>
              {d.steps.map((s) => (
                <Statement key={s.id} id={s.id} when={shortDay(s.at)} title={s.title} detail={s.detail} />
              ))}
            </Statements>
          ) : (
            <Text tone="muted">Nothing has gone out yet.</Text>
          )}
        </Section>
        {d.next ? (
          <Section title="What comes next">
            <Text tone="muted">{d.next}</Text>
          </Section>
        ) : null}
        {d.complaint ? <Complaint c={d.complaint} /> : null}
        {Object.keys(d.answers).length ? <OtherWay d={d} /> : null}
        <SaveFile kind="request" id={d.request.ref} />
        <Text variant="small" tone="muted" selectable>
          {`Our reference: ${d.request.ref}`}
        </Text>
      </Screen>
    </>
  )
}

/** An open question about this company, answered right here. */
function Waiting({ taskIds }: { taskIds: readonly string[] }) {
  const asks = useAsks().data?.items.filter((a) => a.do.type === 'task' && taskIds.includes(a.do.taskId)) ?? []
  const [after, setAfter] = useState<After | null>(null)
  if (!asks.length && !after) return null
  return (
    <View style={{ gap: 22 }}>
      {after ? <AfterSaid after={after} onBack={() => setAfter(null)} /> : null}
      {asks.map((a) => (
        <Question key={a.key} ask={a} onDone={setAfter} />
      ))}
    </View>
  )
}

/** A refused request: the file we prepared, and the regulator's own page. We never file. */
function Complaint({ c }: { c: NonNullable<RequestReport['complaint']> }) {
  const refresh = useRefresh()
  const confirm = useConfirm()
  const openLink = useOpenLink()
  const open = useMutation({ mutationFn: () => api.complaintDocument(c.id) })
  const filed = useMutation({
    mutationFn: () => api.complaintFiled(c.id),
    onSuccess: () => {
      haptics.success()
      void refresh()
    },
  })
  const askFiled = async () => {
    const all = c.companies === 1 ? 'This request closes' : `All ${c.companies} requests in the file close`
    if (await confirm({ title: 'You filed the complaint?', message: `${all} as "complaint filed". We send nothing to the regulator. You cannot change this afterwards.`, confirmLabel: 'I filed it' })) filed.mutate()
  }
  return (
    <Section title={`You can complain to the ${c.regulator}.`}>
      <Text tone="muted">We prepared the file: who each company is, each letter with its date, and each reply. You send it. We never file in your name.</Text>
      <Actions>
        <Button label="Open the file" variant="secondary" loading={open.isPending} onPress={() => open.mutate()} />
        <Link role="button" label="I filed it" busy={filed.isPending} onPress={() => void askFiled()} />
      </Actions>
      {/^https:/.test(c.url) ? <Link label={`The complaint page of the ${c.regulator}`} onPress={() => void openLink(c.url)} style={{ marginTop: -8 }} /> : null}
      <Wrong error={open.error ?? filed.error} />
    </Section>
  )
}

/** What the company said by phone, by post or to their own inbox. Recording it is final, so it asks first. */
function OtherWay({ d }: { d: RequestReport }) {
  const refresh = useRefresh()
  const confirm = useConfirm()
  const [open, setOpen] = useState(false)
  const record = useMutation({
    mutationFn: (answer: string) => api.requestAnswer(d.request.ref, answer),
    onSuccess: () => {
      haptics.success()
      setOpen(false)
      void refresh()
    },
  })
  const ask = async (answer: string, what: string) => {
    if (await confirm({ title: answer, message: `${what} You cannot change this afterwards.`, confirmLabel: 'Record it' })) record.mutate(answer)
  }
  return (
    <Section title="Did it answer you some other way?" note="By phone, by post or in your own inbox. Telling us sends nothing to the company.">
      <Link role="button" label="Tell us what it said" expanded={open} onPress={() => setOpen(!open)} style={{ marginTop: -8 }} />
      {open ? (
        <Rows>
          {Object.entries(d.answers).map(([answer, what]) => (
            <Row key={answer} role="button" label={answer} detail={what} value={record.isPending && record.variables === answer ? 'Recording' : 'Record'} onPress={() => (record.isPending ? undefined : void ask(answer, what))} />
          ))}
        </Rows>
      ) : null}
      <Wrong error={record.error} otherwise="Could not record it. Try again." />
    </Section>
  )
}
