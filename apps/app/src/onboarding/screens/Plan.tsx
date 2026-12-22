import { useMemo, useState } from 'react'
import { View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { COUNSEL_REVIEWED, PACE } from '@sepia/brand'
import { LAWS, type JurisdictionId, type Law } from '@sepia/core'
import { Disclosure } from '../../components/Disclosure'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { Sepia } from '../../guide/Sepia'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Option, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const JOBS: { icon: keyof typeof Ionicons.glyphMap; title: string; body: string }[] = [
  { icon: 'mail-outline', title: 'Letters', body: `Sends a deletion letter to every broker on its list that takes email, up to ${PACE.yearly.lettersPerDay} a day on a yearly plan and ${PACE.monthly.lettersPerDay} a day on a monthly plan, from a mailbox used only for this.` },
  { icon: 'chatbubbles-outline', title: 'Replies', body: 'Reads each reply, answers ID demands and refusals with fixed letters, and never sends a broker your ID.' },
  { icon: 'browsers-outline', title: 'Forms', body: "Tries brokers' web forms in its own browser and keeps a screenshot. This part is in testing, and some sites block it. A form it cannot complete is tracked and tried again." },
  { icon: 'alarm-outline', title: 'Follow-up', body: 'Keeps track of when each answer is due and sends a reminder and a final notice. If a broker bound by a law still refuses or stays silent, it prepares a complaint packet for you to file with the regulator yourself.' },
]

export function AgentScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  return (
    <Step footer={<Cta label="Let's set it up" onPress={ctl.next} />}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
        <Sepia pose="writing" size={110} />
        <View style={{ flex: 1 }}>
          <Headline text={`Removal is ${who.your} agent's job.`} highlight={`${who.your} agent's job`} />
        </View>
      </View>
      <View style={{ gap: space.md }}>
        {JOBS.map((j, i) => (
          <Reveal key={j.title} delay={150 + i * 220}>
            <View style={{ flexDirection: 'row', gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
              <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={j.icon} size={21} color={c.brand} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodyStrong">{j.title}</Text>
                <Text tone="muted" variant="callout">
                  {j.body}
                </Text>
              </View>
            </View>
          </Reveal>
        ))}
      </View>
      <Reveal delay={1100}>
        <Lead>It runs on its own and asks you only when a person is needed. What it could not do is shown, not hidden.</Lead>
      </Reveal>
    </Step>
  )
}

const US_CODES: Partial<Record<JurisdictionId, string>> = {
  'us-ca': 'CA', 'us-va': 'VA', 'us-co': 'CO', 'us-ct': 'CT', 'us-ut': 'UT', 'us-tx': 'TX', 'us-or': 'OR', 'us-mt': 'MT', 'us-ia': 'IA', 'us-in': 'IN',
  'us-tn': 'TN', 'us-de': 'DE', 'us-nh': 'NH', 'us-nj': 'NJ', 'us-ne': 'NE', 'us-md': 'MD', 'us-mn': 'MN', 'us-ky': 'KY', 'us-ri': 'RI',
}

/** Region and country for the profile, derived from the jurisdiction. */
export function placeOf(id: JurisdictionId): { region?: string; country?: string } {
  if (id.startsWith('us-')) return { region: US_CODES[id], country: 'US' }
  if (id === 'uk') return { country: 'United Kingdom' }
  if (id === 'canada') return { country: 'Canada' }
  return {}
}

export function JurisdictionScreen({ ctl, onContinue, saving }: { ctl: OnboardingController; onContinue: () => void; saving: boolean }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const [query, setQuery] = useState('')
  const selected = ctl.data.jurisdiction
  const list = useMemo(() => {
    const all = Object.values(LAWS) as Law[]
    const states = all.filter((l) => l.region === 'US' && l.id !== 'us-other').sort((a, b) => a.place.localeCompare(b.place))
    const rest = all.filter((l) => l.id === 'us-other' || l.region !== 'US')
    const q = query.trim().toLowerCase()
    return [...states, ...rest].filter((l) => !q || l.place.toLowerCase().includes(q) || l.short.toLowerCase().includes(q))
  }, [query])
  const law = selected ? LAWS[selected] : null
  return (
    <Step footer={<Cta label="Continue" disabled={!selected} loading={saving} onPress={onContinue} />}>
      <View style={{ gap: space.md }}>
        {who.dep ? <Headline text={`Where does ${who.first} live?`} highlight="live" /> : <Headline text="Where do you live?" highlight="live" />}
        <Lead>Where {who.dep ? `${who.first} lives` : 'you live'} decides which privacy law the letters name, if Sepia has one on file. The place also helps find the right listings.</Lead>
        <Disclosure field="jurisdiction" />
      </View>
      {law ? (
        <Reveal delay={0} key={law.id}>
          <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', padding: space.lg, borderRadius: radius.lg, backgroundColor: c.brandSoft }}>
            <Ionicons name="shield-checkmark" size={26} color={c.brand} />
            <View style={{ flex: 1 }}>
              <Text variant="bodyStrong">
                {law.binding ? `${law.name} (${law.short})` : 'No state privacy law on file'}
              </Text>
              <Text variant="callout" tone="muted">
                {law.binding
                  ? `Your letters name this law and ask for an answer within ${law.region === 'EU' || law.region === 'UK' ? 'one month' : `${law.responseDays} days`}. Your agent tracks that date.${COUNSEL_REVIEWED ? '' : " A lawyer has not reviewed Sepia's law table yet."}`
                  : 'Sepia has no privacy law on file for your state. Your letters are polite requests: one reminder and no threat. A broker may decline or not answer, and Sepia will tell you when one does.'}
              </Text>
            </View>
          </View>
        </Reveal>
      ) : null}
      <Field label="Search" value={query} onChangeText={setQuery} placeholder="State or country" autoCorrect={false} autoCapitalize="none" />
      <View style={{ gap: space.sm }} role="radiogroup" accessibilityLabel="Where you live">
        {list.map((l) => (
          <Option key={l.id} label={l.place} detail={l.binding ? l.short : undefined} selected={selected === l.id} onPress={() => ctl.update({ jurisdiction: l.id })} />
        ))}
      </View>
      {selected ? (
        <View style={{ gap: space.sm }}>
          <Field label="City (optional)" value={ctl.data.city} onChangeText={(city) => ctl.update({ city })} placeholder="Tells you apart from people with your name" autoComplete="postal-address-locality" textContentType="addressCity" />
          <Disclosure field="place" />
        </View>
      ) : null}
    </Step>
  )
}
