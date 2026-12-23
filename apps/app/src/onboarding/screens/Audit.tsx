import { useEffect } from 'react'
import { ActivityIndicator, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { usePeopleSearch, type PeopleSearchSiteRow } from '../../api'
import { Text } from '../../components/Text'
import { Chip, Notice } from '../../components/ui'
import { Sepia } from '../../guide/Sepia'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const STATUS: Record<PeopleSearchSiteRow['status'], { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  found: { label: 'Found', tone: 'bad' },
  possible: { label: 'Possibly you', tone: 'warn' },
  not_found: { label: 'Not found', tone: 'good' },
  error: { label: 'Could not be read', tone: 'neutral' },
  pending: { label: 'Searching…', tone: 'neutral' },
  skipped: { label: 'Not searched', tone: 'neutral' },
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

  const headline = !d?.scan
    ? { text: `Searching for ${who.dep ? who.first : 'you'}.`, highlight: 'Searching' }
    : running
      ? { text: `Searching ${d.scan.sitesTotal} people-search sites.`, highlight: `${d.scan.sitesTotal} people-search sites` }
      : hits
        ? { text: `${who.dep ? who.first : 'You'} may be listed on ${hits} of them.`, highlight: `${hits} of them` }
        : { text: 'No clear listing on the sites we could read.', highlight: 'No clear listing' }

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
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
        <Sepia pose={done ? (hits ? 'shocked' : 'neutral') : 'thinking'} size={96} />
        <View style={{ flex: 1 }}>
          <Headline text={headline.text} highlight={headline.highlight} />
        </View>
      </View>
      <Lead>
        These are sites that publish people’s names, addresses and relatives. The free audit searches the ones Sepia can search with plain code{d?.scan ? ` (${d.scan.sitesTotal} today)` : ''}. It is not every such site, and not being found
        does not prove {who.dep ? `${who.first} is` : 'you are'} not listed.
      </Lead>

      {scanError ? (
        <Notice tone="warn" icon="alert-circle-outline">
          {scanError}
        </Notice>
      ) : null}
      {q.error && !d ? (
        <Notice tone="warn" icon="alert-circle-outline">
          The results could not be loaded. You can carry on and look at them on your dashboard.
        </Notice>
      ) : null}

      <View style={{ gap: space.sm }} accessibilityLiveRegion="polite" aria-live="polite">
        {!d?.scan ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg }} role="progressbar" accessibilityLabel="Starting the search">
            <ActivityIndicator color={c.brand} />
            <Text tone="muted">Starting the search…</Text>
          </View>
        ) : null}
        {searched.map((s) => {
          const st = STATUS[s.status]
          return (
            <Reveal key={s.siteId} delay={0}>
              <View style={{ padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                  <Text variant="bodyStrong" style={{ flex: 1 }} numberOfLines={1}>
                    {s.name}
                  </Text>
                  <Chip label={s.status === 'possible' ? `Possibly ${who.you}` : st.label} tone={st.tone} />
                </View>
                {s.listings.slice(0, 2).map((l) => (
                  <View key={l.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="person-outline" size={13} color={c.muted} />
                    <Text variant="caption" tone="muted" style={{ flex: 1 }} numberOfLines={1}>
                      {l.name}
                      {l.age ? `, ${l.age}` : ''}
                      {l.locations[0] ? ` · ${l.locations[0]}` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            </Reveal>
          )
        })}
      </View>

      <Text variant="caption" tone="faint">
        {ctl.auditOnly
          ? 'You do not have to wait: results keep arriving in the report. Nothing is sent to these sites but the search itself.'
          : done
          ? 'Your dashboard has a screenshot of up to 3 listings per site. Removal also writes to the data brokers on the official registries, which do not show up in a search like this.'
          : 'You do not have to wait: results keep arriving on your dashboard.'}
      </Text>
    </Step>
  )
}
