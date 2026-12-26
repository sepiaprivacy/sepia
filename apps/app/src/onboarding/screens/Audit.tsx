import { useEffect } from 'react'
import { ActivityIndicator, View } from 'react-native'
import type { Group } from '@sepia/contracts'
import { usePeopleSearch, type PeopleSearchSiteRow } from '../../api'
import { Text } from '../../components/Text'
import { Dot, Notice, PulseDot } from '../../components/ui'
import { haptics } from '../../lib/haptics'
import { NATIVE } from '../../lib/platform'
import { useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { Cta, Guide, Headline, Lead, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const STATUS: Record<PeopleSearchSiteRow['status'], { label: string; group: Group | null }> = {
  found: { label: 'Found', group: 'stuck' },
  possible: { label: 'Possibly you', group: 'needs_you' },
  not_found: { label: 'Not found', group: null },
  error: { label: 'Could not be read', group: null },
  pending: { label: 'Searching…', group: null },
  skipped: { label: 'Not searched', group: null },
}

/**
 * The free audit, as it happens: the people-search sites Sepia can search with plain code, searched for the name
 * and place just given, each result shown the moment it exists. Nothing here is estimated or invented. From here a
 * person either sets up removal or keeps the audit and goes to their dashboard.
 */
export function AuditScreen({ ctl, onAuditOnly, scanError }: { ctl: OnboardingController; onAuditOnly: () => void; scanError: string | null }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const q = usePeopleSearch()
  const d = q.data
  const running = d?.scan?.status === 'running'
  const searched = d?.sites.filter((s) => s.status !== 'skipped' && (s.searchedAt || s.status === 'pending' || s.listings.length)) ?? []
  const hits = d ? d.totals.found + d.totals.possible : 0
  const done = !!d?.scan && !running
  useEffect(() => {
    if (done) haptics.success()
  }, [done])

  const text = !d?.scan
    ? `Searching for ${who.dep ? who.first : 'you'}.`
    : running
      ? `Searching ${d.scan.sitesTotal} sites.`
      : hits
        ? `${who.dep ? who.first : 'You'} may be listed on ${hits} people-search ${hits === 1 ? 'site' : 'sites'}.`
        : 'No clear listing on the sites we could read.'

  return (
    <Step
      footer={
        ctl.auditOnly ? (
          <Cta label="Open the full report" onPress={onAuditOnly} />
        ) : (
          <>
            <Cta label={hits ? 'Have Sepia remove them' : 'Set up removal'} onPress={ctl.next} />
            <SecondaryCta label="Keep the free audit for now" onPress={onAuditOnly} />
          </>
        )
      }
    >
      <Guide pose={done ? (hits ? 'shocked' : 'neutral') : 'thinking'} />
      <View style={{ gap: space.md }}>
        <Headline text={text} />
        <Lead>
          These are sites that publish people’s names, addresses and relatives. The free audit searches the ones Sepia can search with plain code{d?.scan ? ` (${d.scan.sitesTotal} today)` : ''}. It is not every such site, and not being found does not prove {who.dep ? `${who.first} is` : 'you are'} not listed.
        </Lead>
      </View>

      {scanError ? <Notice tone="warn">{scanError}</Notice> : null}
      {q.error && !d ? <Notice tone="warn">The results could not be loaded. You can carry on and look at them on your dashboard.</Notice> : null}

      <View accessibilityLiveRegion="polite" aria-live="polite" style={searched.length ? { borderBottomWidth: 1, borderBottomColor: c.line } : undefined}>
        {!d?.scan ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md }} role="progressbar" accessibilityLabel="Starting the search">
            {NATIVE ? <PulseDot /> : <ActivityIndicator color={c.brand} />}
            <Text tone="muted">Starting the search…</Text>
          </View>
        ) : null}
        {searched.map((s) => {
          const st = STATUS[s.status]
          return (
            <Reveal key={s.siteId} delay={0}>
              <View style={{ paddingVertical: space.md, borderTopWidth: 1, borderTopColor: c.line, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md }}>
                  <Text style={{ flexShrink: 1, fontWeight: '500' }}>{s.name}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                    {st.group ? <Dot group={st.group} size={6} /> : null}
                    <Text variant="micro" tone={s.status === 'found' || s.status === 'possible' ? 'ink' : 'muted'}>
                      {s.status === 'possible' ? `Possibly ${who.you}` : st.label}
                    </Text>
                  </View>
                </View>
                {s.listings.slice(0, 2).map((l) => (
                  <Text key={l.id} variant="callout" tone="muted">
                    {l.name}
                    {l.age ? `, ${l.age}` : ''}
                    {l.locations[0] ? `, ${l.locations[0]}` : ''}
                  </Text>
                ))}
              </View>
            </Reveal>
          )
        })}
      </View>

      <Text variant="callout" tone="muted">
        {ctl.auditOnly
          ? 'You do not have to wait: results keep arriving in the report. Nothing is sent to these sites but the search itself.'
          : done
            ? 'Your dashboard has a screenshot of up to 3 listings per site. Removal also writes to the data brokers on the official registries, which do not show up in a search like this.'
            : 'You do not have to wait: results keep arriving on your dashboard.'}
      </Text>
    </Step>
  )
}
