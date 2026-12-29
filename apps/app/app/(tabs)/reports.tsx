import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import type { CompanyPart, ReportsView } from '@sepia/contracts'
import { useMutation } from '@tanstack/react-query'
import { api, useAuditOnly, useReports } from '../../src/api'
import { useExportData } from '../../src/account/useExportData'
import { Input } from '../../src/components/Input'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { ErrorState, inputType, Link, NO_OUTLINE, Notice, Section, Segmented } from '../../src/components/ui'
import { Wrong } from '../../src/frame/Answered'
import { Opens, Statement, Statements } from '../../src/frame/Statement'
import { config } from '../../src/lib/config'
import { brandName, nf } from '../../src/lib/format'
import { companyLine, pageLine } from '../../src/lib/reports'
import { around, day, many, month, Num, onDay } from '../../src/lib/say'
import { People } from '../../src/profile/People'
import { useDependentName } from '../../src/profile/ProfileProvider'
import { useTheme } from '../../src/theme/ThemeProvider'
import { fonts } from '../../src/theme/tokens'

const SHOW = ['all', 'searches', 'sites', 'companies', 'open'] as const
type Show = (typeof SHOW)[number]
const LABEL: Record<Show, string> = { all: 'All', searches: 'Searches', sites: 'Sites', companies: 'Companies', open: 'Open' }

/** Rows of a list before it asks whether to go on. */
const FEW = 5
const MORE = 60
/** Parts of the companies shown before "The other 12". */
const LARGEST = 3

/** What did you do, and can I see it? Every search and every request, each a report of its own, and one file with all of it. */
export default function Reports() {
  const params = useLocalSearchParams<{ show?: string; part?: string }>()
  const q = useReports()
  const auditOnly = useAuditOnly()
  const name = useDependentName()
  const file = useMutation({ mutationFn: (id: string) => api.complaintDocument(id) })
  const [show, setShow] = useState<Show>('all')
  const [part, setPart] = useState<CompanyPart | null>(null)
  const [find, setFind] = useState('')
  useEffect(() => {
    if (params.show) setShow(SHOW.find((s) => s === params.show) ?? 'all')
    setPart((params.part as CompanyPart) || null)
  }, [params.show, params.part])
  const d = q.data
  const words = find.trim().toLowerCase()
  const hit = useMemo(() => {
    const fits = (at: number | null, ...xs: string[]) => !words || xs.some((x) => x.toLowerCase().includes(words)) || (!!at && month(at).toLowerCase().startsWith(words) && words.length > 2)
    if (!d) return null
    return {
      searches: d.searches.filter((s) => fits(s.startedAt, 'search')),
      pages: d.pages.filter((p) => (show !== 'open' || p.today.standing !== 'gone') && fits(p.askedAt, p.page.site, p.page.domain)),
      companies: d.companies.rows.filter((r) => (show !== 'open' || r.open) && (!part || r.part === part) && fits(r.at, r.name, r.site, r.ref)),
    }
  }, [d, words, show, part])

  const top = <People />
  if (!d || !hit) return <Screen top={top} title={q.error ? 'Reports.' : 'One moment.'}>{q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}</Screen>
  const nothing = !d.searches.length && !d.companies.total
  const all = show === 'all' && !words
  const on = (s: Show) => show === s || show === 'all'
  const sites = (on('sites') || show === 'open') && hit.pages.length
  const companies = (on('companies') || show === 'open') && (hit.companies.length || (all && d.companies.total))
  return (
    <Screen top={top} title={nothing ? 'Every search and every letter will stand here.' : 'Everything we did, and what came of it.'} lead={nothing ? `Each with its proof, from the first day${name ? ` we work for ${name}` : ''}.` : undefined} onRefresh={() => q.refetch()}>
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {nothing ? null : (
        <View style={{ gap: 8, marginTop: -6 }}>
          <Find value={find} onChange={setFind} />
          <Segmented
            label="Which reports"
            value={show}
            onChange={(s) => {
              setShow(s)
              setPart(null)
            }}
            options={SHOW.filter((s) => !(auditOnly && (s === 'companies' || s === 'open'))).map((id) => ({ id, label: LABEL[id] }))}
          />
        </View>
      )}
      {on('searches') && hit.searches.length ? <Searches d={d} rows={hit.searches} few={all} onAll={() => setShow('searches')} /> : null}
      {sites ? (
        <Group title="Pages we work on" few={all} total={hit.pages.length} onAll={() => setShow('sites')}>
          {(n) =>
            hit.pages.slice(0, n).map((p) => (
              <Statement key={p.page.listingId} id={p.page.listingId} title={p.page.site} struck={p.today.standing === 'gone'} says={`${p.page.site}. ${pageLine(p)}`} detail={pageLine(p)} onPress={() => router.push(p.to as never)} />
            ))
          }
        </Group>
      ) : null}
      {companies ? (
        <Group title="Companies" lead={words || part ? undefined : <Parts d={d} name={name} onPick={(p) => (setShow('companies'), setPart(p))} />} few={all} total={hit.companies.length} onAll={() => setShow('companies')}>
          {(n) => hit.companies.slice(0, n).map((r) => <Statement key={r.ref} id={r.ref} title={brandName(r.name)} detail={companyLine(r)} onPress={() => router.push(`/request/${r.ref}`)} />)}
        </Group>
      ) : null}
      {part ? <Link role="button" label="Every company" onPress={() => setPart(null)} style={{ marginTop: -16 }} /> : null}
      {!nothing && !(on('searches') && hit.searches.length) && !sites && !companies ? <Text tone="muted">{words ? `Nothing here is called “${find.trim()}”.` : show === 'open' ? 'Nothing is open. Every request has ended.' : 'Nothing here yet.'}</Text> : null}
      {all && (d.longer.length || d.complaints.length || d.unplaced) ? (
        <Section title="Also here">
          <Statements>
            {d.longer.map((k) => (
              <Statement key={k} id={k} title={k === 'year' ? 'Your year' : 'Your first 90 days'} detail="Before and after, month by month, and what did not work." onPress={() => router.push(`/report/${k}`)} />
            ))}
            {d.complaints.map((c) => (
              <Statement key={c.id} id={c.id} title={`A complaint to the ${c.regulator}`} detail={c.filedAt ? `You filed it ${onDay(c.filedAt)}. This is the file.` : 'We prepared the file. You send it, if you want to.'} role="button" onPress={() => file.mutate(c.id)} />
            ))}
            {d.unplaced ? <Statement id="unplaced" title="Mail we could not place" detail={`${Num(d.unplaced)} ${many(d.unplaced, 'message belongs', 'messages belong')} to no request we sent.`} onPress={() => router.push({ pathname: '/mailbox', params: { show: 'unplaced' } })} /> : null}
          </Statements>
          <Wrong error={file.error} otherwise="The file could not be opened. Try again." />
        </Section>
      ) : null}
      {all && d.companies.total ? <Link label="Every letter and reply, by date" onPress={() => router.push('/mailbox')} style={{ marginTop: -16 }} /> : null}
      {all && !nothing ? <TakeIt /> : null}
    </Screen>
  )
}

function Find({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { c } = useTheme()
  const [focused, setFocused] = useState(false)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: focused ? 2 : 1, borderColor: focused ? c.brand : c.muted, borderRadius: 4, paddingLeft: focused ? 13 : 14, minHeight: 48 }}>
      <Input value={value} onChangeText={onChange} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} placeholder="Find a company or a site" placeholderTextColor={c.faint} accessibilityLabel="Find a company or a site" autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={[inputType, { flex: 1, minWidth: 0, color: c.ink, fontFamily: fonts.regular, fontWeight: 'normal', minHeight: 46 }, NO_OUTLINE]} />
      {value ? <Link role="button" label="Clear" says="Clear the search" onPress={() => onChange('')} style={{ paddingHorizontal: 14 }} /> : null}
    </View>
  )
}

/** A list that starts short on the page with everything, and goes on when asked. */
function Group({ title, lead, few, total, onAll, children }: { title: string; lead?: ReactNode; few: boolean; total: number; onAll: () => void; children: (n: number) => ReactNode }) {
  const [n, setN] = useState(MORE)
  const shown = few ? FEW : n
  return (
    <Section title={title}>
      {lead}
      {total ? <Statements>{children(shown)}</Statements> : null}
      {total > shown ? <Link role="button" label={few ? `All ${nf(total)}` : `Show ${nf(Math.min(MORE, total - shown))} more`} says={few ? `All ${nf(total)}: ${title}` : undefined} onPress={() => (few ? onAll() : setN(n + MORE))} /> : null}
    </Section>
  )
}

function Searches({ d, rows, few, onAll }: { d: ReportsView; rows: ReportsView['searches']; few: boolean; onAll: () => void }) {
  return (
    <Group title="Searches" few={few} total={rows.length} onAll={onAll}>
      {(n) => (
        <>
          {rows.slice(0, n).map((s) => (
            <Statement key={s.id} id={s.id} title={s.status === 'running' ? `Searching ${nf(s.sites)} sites now` : `Search of ${nf(s.sites)} sites, ${day(s.startedAt)}`} detail={s.said} onPress={() => router.push(`/search/${s.id}`)} />
          ))}
          {d.nextSearchAt && rows[0]?.status !== 'running' ? (
            <Text variant="small" tone="muted" style={{ paddingTop: 8, paddingBottom: 8 }}>
              We search again {around(d.nextSearchAt)}.
            </Text>
          ) : null}
        </>
      )}
    </Group>
  )
}

/** How the companies stand, the largest parts first, each a line that opens them. The rest is one press away, and together they are all. */
function Parts({ d, name, onPick }: { d: ReportsView; name: string | null; onPick: (p: CompanyPart) => void }) {
  const [all, setAll] = useState(false)
  const { total, written, parts } = d.companies
  const sorted = [...parts].sort((a, b) => b.n - a.n)
  // One more line is not worth hiding.
  const shown = all || sorted.length <= LARGEST + 1 ? sorted : sorted.slice(0, LARGEST)
  const rest = total - shown.reduce((n, p) => n + p.n, 0)
  return (
    <View style={{ gap: 14, marginBottom: 6 }}>
      <Text tone="muted">{written === total ? `We wrote to all ${nf(total)}.` : `We wrote to ${nf(written)} of ${nf(total)}.`}</Text>
      <View style={{ marginVertical: -6 }}>
        {shown.map((p) => {
          const said = name ? p.said.replace(/\byou\b/g, name).replace(/\byour\b/g, `${name}’s`) : p.said
          return (
            <Pressable key={p.part} role="button" accessibilityLabel={`${nf(p.n)} ${said}. See them`} onPress={() => onPick(p.part)}>
              {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
                <View style={{ flexDirection: 'row', columnGap: 16, paddingVertical: 10 }}>
                  <Text variant="item" style={{ flex: 1, textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
                    <Text variant="item" style={{ fontWeight: '500' }}>
                      {nf(p.n)}
                    </Text>
                    {` ${said}`}
                  </Text>
                  <Opens />
                </View>
              )}
            </Pressable>
          )
        })}
      </View>
      {rest ? <Link role="button" label={`The other ${nf(rest)}`} says={`How the other ${nf(rest)} companies stand`} expanded={false} onPress={() => setAll(true)} style={{ marginTop: -10 }} /> : null}
    </View>
  )
}

/** Everything as one file: theirs, also when they leave. */
function TakeIt() {
  const exporter = useExportData()
  return (
    <View style={{ marginTop: -22 }}>
      <Link role="button" label={exporter.pending ? 'Making the file' : 'Save everything as one file'} busy={exporter.pending} disabled={exporter.pending} onPress={exporter.run} />
      <Text variant="small" tone="muted">
        {`Every search, letter, reply and picture we still have.${config.mode === 'self' ? '' : ' We email you each time it is saved, in case it was not you.'}`}
      </Text>
      {exporter.note ? (
        <View style={{ marginTop: 12 }}>
          <Notice tone={exporter.note.tone}>{exporter.note.text}</Notice>
        </View>
      ) : null}
    </View>
  )
}
