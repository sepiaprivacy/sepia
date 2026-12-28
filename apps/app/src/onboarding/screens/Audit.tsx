import { useEffect } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { usePeopleSearch } from '../../api'
import { useBilling } from '../../billing/useBilling'
import { SiteProof } from '../../components/SiteProof'
import { Text } from '../../components/Text'
import { Dot, Facts, Notice, PulseDot } from '../../components/ui'
import { haptics } from '../../lib/haptics'
import { NATIVE } from '../../lib/platform'
import { answerCounts, siteResult, sinceThen } from '../../lib/search-proof'
import { useLayout, useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { Cta, Headline, Lead, Opening, Pair, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

/**
 * The free audit, as it happens: the people-search sites Sepia can search with plain code, searched for the name
 * and place just given, each result shown the moment it exists and open to its proof. Nothing here is estimated or invented. From here a
 * person either sets up removal or keeps the audit and goes to their dashboard.
 */
export function AuditScreen({ ctl, onAuditOnly, scanError }: { ctl: OnboardingController; onAuditOnly: () => void; scanError: string | null }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const billing = useBilling()
  // This app can neither sell a plan nor take a code, and there is none yet: removal cannot be had here, so it is not offered.
  const noOffer = billing.shut && billing.status?.removal === false
  const who = useWho(ctl.data.legalName)
  const q = usePeopleSearch()
  const d = q.data
  const running = d?.scan?.status === 'running'
  const searched = d?.sites.filter((s) => s.status !== 'skipped' && (s.searchedAt || s.status === 'pending' || s.listings.length)) ?? []
  const hits = d ? d.totals.found + d.totals.possible : 0
  const done = !!d?.scan && !running
  const counts = done ? answerCounts(d) : null
  // Every site refused or was unreadable: that is no result at all, and not a clean one.
  const silent = done && !hits && counts !== null && !counts[0]!.value
  useEffect(() => {
    if (done) haptics.success()
  }, [done])

  const [text, quiet] = !d?.scan
    ? ['Searching', `for ${who.dep ? who.first : 'you'}.`]
    : running
      ? ['Searching', `${d.scan.sitesTotal} people-search sites.`]
      : silent
        ? ['No site gave an answer', 'this time.']
        : hits
        ? [`${who.dep ? who.first : 'You'} may be listed`, `on ${hits} people-search ${hits === 1 ? 'site' : 'sites'}.`]
        : ['No clear listing', 'on the sites we could read.']
  const words = { mine: ctl.data.legalName }
  // Where the investigator works, one step at a time and why; and a site says that it is searched only while it is.
  const now = running ? (d.case?.now.find((s) => s.state === 'now') ?? null) : null
  const busy = d?.case ? new Set(d.case.now.flatMap((s) => (s.state === 'now' && s.siteId ? [s.siteId] : []))) : null

  return (
    <Step
      // While it searches, a lens; then the number of sites that came out of it. Both are made of the name that was searched.
      scene={done && hits ? { kind: 'large', lines: [String(hits)], words } : { kind: 'shape', shape: 'lens', words }}
      // Beside the big number, what that number is.
      read={
        !d?.scan
          ? undefined
          : done && hits
            ? { label: `Sites that may list ${who.dep ? who.first : 'you'}`, value: `${String(hits)} of ${String(searched.length)}`, state: 'Audit done', quiet: true }
            : { label: 'Sites in this search', value: String(d.scan.sitesTotal), state: running ? 'Searching' : 'Audit done' }
      }
      footer={
        ctl.auditOnly ? (
          <Cta label="Open the full report" onPress={onAuditOnly} />
        ) : noOffer ? (
          <Cta label="Open my dashboard" onPress={onAuditOnly} />
        ) : (
          <Pair>
            <Cta label={hits ? 'Have Sepia remove them' : 'Set up removal'} onPress={ctl.next} />
            <SecondaryCta label="Keep the free audit for now" onPress={onAuditOnly} />
          </Pair>
        )
      }
    >
      <Opening>
        <Headline small text={text!} quiet={quiet} />
        <Lead>
          These are sites that publish people’s names, addresses and relatives. The free audit searches the ones Sepia can search with plain code{d?.scan ? ` (${d.scan.sitesTotal} today)` : ''}. It is not every such site, and not being found does not prove {who.dep ? `${who.first} is` : 'you are'} not listed.
        </Lead>
      </Opening>

      {scanError ? <Notice tone="warn">{scanError}</Notice> : null}
      {q.error && !d ? <Notice tone="warn">The results could not be loaded. You can carry on and look at them on your dashboard.</Notice> : null}

      {counts ? <Facts items={counts.map(({ label, value }) => ({ k: label, v: `${value} ${value === 1 ? 'site' : 'sites'}` }))} /> : null}

      {now ? (
        <View style={{ gap: 2 }}>
          <Text variant="bodyStrong">{now.what}</Text>
          {now.why ? (
            <Text variant="callout" tone="muted">
              {now.why}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View accessibilityLiveRegion="polite" aria-live="polite" style={searched.length ? { borderBottomWidth: 1, borderBottomColor: c.line } : undefined}>
        {!d?.scan ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md }} role="progressbar" accessibilityLabel="Starting the search">
            {NATIVE ? <PulseDot /> : <ActivityIndicator color={c.brand} />}
            <Text tone="muted">Starting the search…</Text>
          </View>
        ) : null}
        {searched.map((s) => {
          const st = busy && running && s.status === 'pending' && !busy.has(s.siteId) ? { label: 'Waits its turn', tone: 'neutral' as const } : siteResult(s, who.dep ? who.first : null, running)
          const people = s.listings.slice(0, 2).map((l) => [l.name, l.age, l.locations[0]].filter(Boolean).join(', '))
          const since = sinceThen(s)
          return (
            <Reveal key={s.siteId} delay={0}>
              <View style={{ paddingVertical: space.md, borderTopWidth: 1, borderTopColor: c.line }}>
                <SiteProof site={s} says={[s.name, st.label, ...people, since].filter(Boolean).join('. ')}>
                  <View style={large ? { gap: 2 } : { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md }}>
                    {/* A site's name is often one long word. At the largest text it takes a line of its own, and shrinks before it breaks. */}
                    <Text style={{ flexShrink: 1, fontWeight: '500' }} {...(large ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.5 } : null)}>{s.name}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                      {st.tone === 'neutral' ? null : <Dot group={st.tone === 'bad' ? 'stuck' : 'needs_you'} size={6} />}
                      <Text variant="micro" tone={st.tone === 'neutral' ? 'muted' : 'ink'}>
                        {st.label}
                      </Text>
                    </View>
                  </View>
                  {people.map((p, i) => (
                    <Text key={i} variant="callout" tone="muted" style={{ marginTop: 2 }}>
                      {p}
                    </Text>
                  ))}
                  {since ? (
                    <Text variant="caption" tone="muted" style={{ marginTop: 2 }}>
                      {since}
                    </Text>
                  ) : null}
                </SiteProof>
              </View>
            </Reveal>
          )
        })}
      </View>

      <Text variant="callout" tone="muted">
        {ctl.auditOnly
          ? 'You do not have to wait: results keep arriving in the report. Nothing is sent to these sites but the search itself.'
          : done
            ? noOffer
              ? 'Your dashboard has a screenshot of up to 3 listings per site.'
              : 'Your dashboard has a screenshot of up to 3 listings per site. Removal also writes to the data brokers on the official registries, which do not show up in a search like this.'
            : 'You do not have to wait: results keep arriving on your dashboard.'}
      </Text>
    </Step>
  )
}
