import { View } from 'react-native'
import { Text } from '../../components/Text'
import { COVERAGE_LABEL, REGISTRY, TOP_DENIERS } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { firstName, nf, pct } from '../../lib/format'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Option, Reveal, Step } from '../components'
import type { EmailAge, OnboardingController } from '../state'
import { useWho } from '../subject'

const AGES: { id: EmailAge; label: string }[] = [
  { id: 'lt2', label: 'Less than 2 years' },
  { id: '2to5', label: '2 to 5 years' },
  { id: '5to10', label: '5 to 10 years' },
  { id: '10plus', label: 'More than 10 years' },
]

export function EmailAgeScreen({ ctl }: { ctl: OnboardingController }) {
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const ages = who.dep ? [{ id: 'none' as EmailAge, label: `${who.first} doesn't have one yet` }, ...AGES] : AGES
  return (
    <Step footer={<Cta label="Continue" disabled={!ctl.data.emailAge} onPress={ctl.next} />}>
      <Sepia pose="thinking" size={96} />
      <View style={{ gap: space.md }}>
        {who.dep ? (
          <Headline text={`How long has ${who.first} had an email address?`} highlight="email address" />
        ) : (
          <Headline text={`${first ? `${first}, how` : 'How'} long have you had your main email address?`} highlight="main email address" />
        )}
        <Lead>{who.dep ? 'An email address is one of the things brokers match records by.' : 'An older address has had more time to end up in broker records.'}</Lead>
      </View>
      <View style={{ gap: space.sm }} role="radiogroup" accessibilityLabel={who.dep ? `How long ${who.first} has had an email address` : 'How long you have had your email address'}>
        {ages.map((a) => (
          <Option key={a.id} label={a.label} selected={ctl.data.emailAge === a.id} onPress={() => ctl.update({ emailAge: a.id })} />
        ))}
      </View>
    </Step>
  )
}

const FOOTPRINT: { id: string; label: string; detail: string }[] = [
  { id: 'home', label: 'Owned or rented a home', detail: 'Property, tenant and utility records' },
  { id: 'voter', label: 'Registered to vote', detail: 'Voter files are sold in many states' },
  { id: 'shopping', label: 'Used loyalty cards or shopped online', detail: 'Purchase and marketing data' },
  { id: 'sweeps', label: 'Entered a sweepstakes, quiz or survey', detail: 'Sold on as lead lists' },
  { id: 'car', label: 'Bought or leased a car', detail: 'Registration and finance data' },
  { id: 'moved', label: 'Moved in the last 5 years', detail: 'Change-of-address data' },
  { id: 'social', label: 'Have public social media profiles', detail: 'Public profiles can be copied into people-search sites' },
  { id: 'peopleSearch', label: 'Looked someone up on a people-search site', detail: 'Some sites keep a record of searches' },
]

export function FootprintScreen({ ctl }: { ctl: OnboardingController }) {
  const picked = ctl.data.footprint
  const none = picked.includes('none')
  const toggle = (id: string) => {
    if (id === 'none') return ctl.update({ footprint: none ? [] : ['none'] })
    const base = picked.filter((x) => x !== 'none')
    ctl.update({ footprint: base.includes(id) ? base.filter((x) => x !== id) : [...base, id] })
  }
  const who = useWho(ctl.data.legalName)
  const list = who.dep ? [{ id: 'school', label: 'Enrolled in school, camps or sports leagues', detail: 'Directory and enrolment data' }, ...FOOTPRINT] : FOOTPRINT
  return (
    <Step footer={<Cta label="Continue" disabled={picked.length === 0} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        {who.dep ? <Headline text={`Which of these apply to ${who.first}?`} highlight={who.first} /> : <Headline text="Which of these have you done?" highlight="done" />}
        <Lead>Pick all that apply. Each is a kind of record brokers are known to collect.</Lead>
      </View>
      <View style={{ gap: space.sm }}>
        {list.map((f) => (
          <Option key={f.id} multi label={f.label} detail={f.detail} selected={picked.includes(f.id)} onPress={() => toggle(f.id)} />
        ))}
        <Option multi label="None of these" selected={none} onPress={() => toggle('none')} />
      </View>
    </Step>
  )
}

/**
 * What is known, after the two questions. No personal number: a quiz cannot tell how many brokers hold a file on
 * someone, so the screen says that and shows only figures from the registry (src/data/brokerFacts.ts, generated).
 */
export function RevealScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const picked = ctl.data.footprint.filter((f) => f !== 'none').length
  const [a, b] = TOP_DENIERS
  return (
    <Step footer={<Cta label="So what can I do?" onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={`${first ? `${first}, here` : 'Here'} is what is known.`} highlight="what is known" />
        <Lead>
          {picked > 0 ? `You picked ${picked} ${picked === 1 ? 'kind' : 'kinds'} of record that brokers collect. ` : ''}
          Nobody can tell from a few answers how many brokers hold a file on {who.dep ? who.first : 'you'}, and Sepia will not guess. These numbers are real.
        </Lead>
      </View>

      <Reveal delay={150}>
        <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: space.lg, gap: space.md }}>
          {[
            { n: nf(REGISTRY.brokers), t: 'data brokers are registered in California alone.' },
            { n: nf(REGISTRY.deleteRequests), t: 'deletion requests they reported receiving in their latest filings.' },
            { n: nf(REGISTRY.deleteDenied), t: 'of those they reported denying. A denial can also mean the broker could not verify the request.' },
          ].map((x) => (
            <View key={x.t} style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
              <Text variant="number" color={c.brand} style={{ minWidth: 112 }}>
                {x.n}
              </Text>
              <Text tone="muted" style={{ flex: 1 }}>
                {x.t}
              </Text>
            </View>
          ))}
        </View>
      </Reveal>

      {a && b ? (
        <Reveal delay={500}>
          <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: space.lg, gap: space.md }}>
            <Text variant="bodyStrong">Some brokers deny most of the requests they get.</Text>
            {[a, b].map((x) => (
              <View key={x.id} style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                <Text variant="number" color={c.danger} style={{ minWidth: 72 }}>
                  {pct(x.denied, x.requests)}%
                </Text>
                <Text tone="muted" style={{ flex: 1 }}>
                  of deletion requests denied by <Text variant="bodyStrong">{x.display}</Text> in its latest filing ({nf(x.denied)} of {nf(x.requests)}).
                </Text>
              </View>
            ))}
            <Text variant="caption" tone="faint">
              Source: the brokers' own reports to the California data broker registry.
            </Text>
          </View>
        </Reveal>
      ) : null}

      <Reveal delay={900}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
          <Sepia pose="thinking" size={110} />
          <Text variant="bodyStrong" style={{ flex: 1 }}>
            Sepia has {COVERAGE_LABEL} companies on its list. Writing to each one by hand, and tracking each answer, is the work your agent does.
          </Text>
        </View>
      </Reveal>
    </Step>
  )
}
