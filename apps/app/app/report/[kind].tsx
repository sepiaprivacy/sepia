import { useState } from 'react'
import { Platform, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useMutation } from '@tanstack/react-query'
import { ApiError, useReport, type ProgressReport } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, Link, Button, ErrorState, Loading, Section, Segmented } from '../../src/components/ui'
import { deliverText } from '../../src/lib/files'
import { brandName, longDate, nf, shortDate } from '../../src/lib/format'
import { useLayout } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'
import { MessageView } from '../../src/updates/blocks'
import { printReport, reportHtml, reportText } from '../../src/updates/report'
import { monthText } from '../../src/updates/words'

type Copy = 'mine' | 'show'

/**
 * The 90 days or the year, on one page. Two copies: the person's own, with the names of the companies, and one to show
 * somebody, with numbers only and no name on it. Neither is ever emailed or put behind an open link.
 */
export default function ReportScreen() {
  const gate = useAuthGate()
  const params = useLocalSearchParams<{ kind: string }>()
  const kind = params.kind === 'year' ? 'year' : 'ninety_days'
  const q = useReport(kind, !gate)
  const [copy, setCopy] = useState<Copy>('mine')
  const web = Platform.OS === 'web'
  const save = useMutation({
    mutationFn: async (r: ProgressReport) => {
      // The browser makes the PDF: "Save as PDF" is one of its printers. A phone gets the same words as a text file.
      if (web) return printReport(reportHtml(r, copy === 'mine'))
      await deliverText(reportText(r, copy === 'mine'), `sepia-${kind === 'year' ? 'year' : '90-days'}.txt`, 'text/plain')
    },
  })
  if (gate) return gate
  if (q.isPending) return <Loading label="Counting" />
  const r = q.data
  // Opened before its day, from an old link or a guess: nothing failed, and trying again cannot help.
  const tooEarly = q.error instanceof ApiError && q.error.code === 'too_early' ? q.error.message : null
  return (
    <Screen deep title={tooEarly ? 'Not yet.' : r?.message.headline.filter(Boolean).join(' ')} lead={tooEarly ?? (r ? `${longDate(r.from)} to ${longDate(r.to)}` : undefined)}>
      {tooEarly ? (
        <Link label="Everything so far is in Reports" onPress={() => router.replace('/reports')} />
      ) : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {r ? (
        <>
          <MessageView message={r.message} />
          <Months r={r} />
          <View nativeID="report-controls" style={{ gap: space.lg }}>
            <Segmented
              label="Which copy"
              value={copy}
              onChange={setCopy}
              options={[
                { id: 'mine', label: 'Mine, with names' },
                { id: 'show', label: 'To show somebody' },
              ]}
            />
            <Text variant="small" tone="muted">
              {copy === 'mine' ? 'With the names of the companies and sites. Keep it, in case one of them starts again.' : 'Numbers only. It names no company, no site and not you.'}
            </Text>
            <Actions>
              <Button label={web ? 'Save as PDF' : 'Share or save'} size="sm" loading={save.isPending} onPress={() => save.mutate(r)} />
            </Actions>
            {web ? (
              <Text variant="small" tone="muted">
                Your browser’s print window opens. Choose “Save as PDF” there.
              </Text>
            ) : null}
          </View>
          {copy === 'mine' ? <Names r={r} /> : null}
        </>
      ) : null}
    </Screen>
  )
}

function Months({ r }: { r: ProgressReport }) {
  const { large, scale } = useLayout()
  if (r.months.length < 2) return null
  const cols = [['letters', 'Letters'], ['answered', 'Answered'], ['deleted', 'Deleted'], ['pagesGone', 'Pages gone']] as const
  const col = { width: 74 * Math.min(scale, 1.3), textAlign: 'right' as const }
  return (
    <Section title="Month by month">
      <View>
        {large ? null : (
          <View aria-hidden style={{ flexDirection: 'row', paddingBottom: space.sm }}>
            <View style={{ flex: 1 }} />
            {cols.map(([k, label]) => (
              <Text key={k} variant="small" tone="faint" style={[col]}>
                {label}
              </Text>
            ))}
          </View>
        )}
        {r.months.map((m) => (
          <View key={m.month} accessible accessibilityLabel={`${monthText(m.month)}: ${cols.map(([k, label]) => `${label} ${m[k]}`).join(', ')}`} style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'baseline', paddingVertical: 10 }}>
            <Text variant="small" style={large ? undefined : { flex: 1 }}>
              {monthText(m.month).replace(/ \d+$/, (y) => (large ? y : ''))}
            </Text>
            {large ? (
              <Text variant="small" tone="muted">
                {cols.map(([k, label]) => `${label} ${m[k]}`).join(', ')}
              </Text>
            ) : (
              cols.map(([k]) => (
                <Text key={k} variant="small" tone={m[k] ? 'ink' : 'faint'} style={col}>
                  {nf(m[k])}
                </Text>
              ))
            )}
          </View>
        ))}
      </View>
    </Section>
  )
}

/** Only on the person's own copy. */
function Names({ r }: { r: ProgressReport }) {
  return (
    <>
      {r.confirmations.length ? (
        <Section title="Said in writing" note="Companies that wrote that they deleted the data, in their own words where there are any.">
          <View>
            {r.confirmations.map((x, i) => (
              <View key={`${x.ref}${x.at}`} style={{ paddingVertical: space.md, gap: space.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.lg }}>
                  <Text variant="bodyStrong" style={{ flexShrink: 1 }}>
                    {brandName(x.company)}
                  </Text>
                  <Text variant="small" tone="muted">
                    {shortDate(x.at)}
                  </Text>
                </View>
                {x.quote ? (
                  <Text variant="small" tone="muted" selectable>
                    “{x.quote}”
                  </Text>
                ) : null}
                <Text variant="small" tone="muted" selectable>
                  {x.ref}
                </Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}
      {r.pages.length ? (
        <Section title="Pages we checked" note="People-search pages that showed the person, opened again by Sepia, and no longer showing them.">
          <View>
            {r.pages.map((x, i) => (
              <View key={x.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.lg, paddingVertical: 10 }}>
                <Text variant="small">{x.site}</Text>
                <Text variant="small" tone="muted">
                  gone {shortDate(x.goneAt)}
                </Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}
    </>
  )
}
