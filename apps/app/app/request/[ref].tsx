import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { ApiImage } from '../../src/components/ApiImage'
import { Stack, useLocalSearchParams } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { LAWS, type JurisdictionId } from '@sepia/core'
import type { FormOutcome } from '@sepia/contracts'
import { useRequestDetail, type RequestDetail } from '../../src/api'
import { MOCK_SCREENSHOT } from '../../src/api/mock'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Card, Chip, ErrorState, Loading, Pill, SectionTitle } from '../../src/components/ui'

import { longDate, relative, shortDate, time } from '../../src/lib/format'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { radius, space } from '../../src/theme/tokens'

const OUTCOME: Record<FormOutcome, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  submitted: { label: 'Submitted', tone: 'good' },
  unconfirmed: { label: 'May have been sent, not confirmed', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'warn' },
  needs_id: { label: 'Wanted ID, refused', tone: 'warn' },
  captcha_failed: { label: 'Human check not passed', tone: 'bad' },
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

function Header({ d }: { d: RequestDetail }) {
  const { c } = useTheme()
  const r = d.request
  const law = LAWS[r.law as JurisdictionId]
  const info: [string, string, boolean?][] = [
    ['Sent', r.sentAt ? longDate(r.sentAt) : 'Not yet'],
    ['Legal deadline', r.dueAt ? `${shortDate(r.dueAt)} (${relative(r.dueAt)})` : '—', r.overdue],
    ['Law', law ? (law.short === 'request' ? 'Request (no state law)' : `${law.short} · ${law.place}`) : r.law],
    ['Escalation', ['First letter', 'Reminder sent', 'Final notice sent'][r.escalation] ?? '—'],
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
    </View>
  )
}

function Messages({ d }: { d: RequestDetail }) {
  return (
    <View>
      <SectionTitle title="Letters and replies" note={d.messages.length ? `${d.messages.length} message${d.messages.length > 1 ? 's' : ''}` : undefined} />
      {d.messages.length === 0 ? (
        <Card>
          <Text tone="muted">{d.request.channel === 'form' ? 'This broker takes requests through its web form only — see the form runs below.' : 'Nothing sent yet. This letter is queued.'}</Text>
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
        {m.classifiedAs ? <Chip label={`Your agent read this as: ${m.classifiedAs.replace(/_/g, ' ')}`} icon="reader-outline" /> : null}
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
            <Text variant="callout" selectable style={{ lineHeight: 22 }}>
              {m.text}
            </Text>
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
      <SectionTitle title="Form runs" note="Your agent fills the broker's form itself and keeps proof" />
      <View style={{ gap: space.md }}>
        {d.formRuns.map((f) => (
          <Card key={f.id} style={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Chip label={OUTCOME[f.outcome].label} tone={OUTCOME[f.outcome].tone} />
              <Text variant="caption" tone="muted">
                {shortDate(f.at)} {time(f.at)}
              </Text>
            </View>
            <Text tone="muted" variant="callout">
              {f.notes}
            </Text>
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
