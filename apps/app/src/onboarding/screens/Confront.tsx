import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Text } from '../../components/Text'
import { REGISTRY, TOP_DENIERS } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { firstName, nf, pct } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { CountUp, Cta, Headline, Lead, Option, Reveal, Step } from '../components'
import { exposureEstimate, type EmailAge, type OnboardingController } from '../state'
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
        <Lead>{who.dep ? 'Children are profiled from school, sports, apps and family records, email or not.' : 'Be honest. Older addresses have been collected, sold and resold more times.'}</Lead>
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
  { id: 'social', label: 'Have public social media profiles', detail: 'Scraped into people-search sites' },
  { id: 'peopleSearch', label: 'Looked someone up on a people-search site', detail: 'Searches get logged and linked' },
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
    <Step footer={<Cta label={who.dep ? `See how exposed ${who.first} is` : 'See how exposed I am'} disabled={picked.length === 0} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        {who.dep ? <Headline text={`Which of these apply to ${who.first}?`} highlight={who.first} /> : <Headline text="Which of these have you done?" highlight="done" />}
        <Lead>Pick all that apply. Each is a common source brokers buy from.</Lead>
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

/** The gut punch: a personal estimate, then the registry's own numbers. */
export function RevealScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const [ready, setReady] = useState(false)
  const first = firstName(ctl.data.legalName) || 'You'
  const who = useWho(ctl.data.legalName)
  const estimate = exposureEstimate(ctl.data.emailAge, ctl.data.footprint.filter((f) => f !== 'none'), REGISTRY.brokers)
  const hours = Math.round((estimate * 15) / 60)
  const [a, b] = TOP_DENIERS
  useEffect(() => {
    const t = setTimeout(() => {
      setReady(true)
      haptics.heavy()
    }, 1600)
    return () => clearTimeout(t)
  }, [])
  if (!ready) {
    return (
      <Step center>
        <View style={{ alignItems: 'center', gap: space.lg }} role="progressbar" accessibilityLabel="Checking the broker registries">
          <ActivityIndicator color={c.brand} size="large" />
          <Text tone="muted" center>
            Checking {REGISTRY.brokers} brokers on the California, Oregon and Texas registries…
          </Text>
        </View>
      </Step>
    )
  }
  return (
    <Step footer={<Cta label="So what can I do?" onPress={ctl.next} />}>
      <View style={{ gap: space.xs }}>
        <Reveal delay={0}>
          <Text variant="headline" tone="muted">
            {first}, about
          </Text>
        </Reveal>
        <Reveal delay={100}>
          <CountUp to={estimate} color={c.brand} />
        </Reveal>
        <Reveal delay={250}>
          <Text variant="title">data brokers likely have a file on {who.dep ? who.first : 'you'}.</Text>
        </Reveal>
        <Reveal delay={600}>
          <Text tone="muted" style={{ marginTop: space.sm }}>
            Name, addresses, phone numbers, relatives, income estimates and shopping habits, bought and sold without asking {who.dep ? 'anyone' : 'you'}. This is an estimate from your answers.
          </Text>
        </Reveal>
      </View>

      {a && b ? (
        <Reveal delay={1300}>
          <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: space.lg, gap: space.md }}>
            <Text variant="bodyStrong">And asking once is rarely enough.</Text>
            {[a, b].map((x) => (
              <View key={x.id} style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                <Text variant="number" color={c.danger} style={{ minWidth: 72 }}>
                  {pct(x.denied, x.requests)}%
                </Text>
                <Text tone="muted" style={{ flex: 1 }}>
                  of deletion requests denied by <Text variant="bodyStrong">{x.display}</Text> last year ({nf(x.denied)} of {nf(x.requests)}).
                </Text>
              </View>
            ))}
            <Text variant="caption" tone="faint">
              Source: the brokers' own reports to the California data broker registry.
            </Text>
          </View>
        </Reveal>
      ) : null}

      <Reveal delay={2100}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
          <Sepia pose="shocked" size={110} />
          <Text variant="bodyStrong" color={c.warn} style={{ flex: 1 }}>
            Doing it yourself: {nf(estimate)} letters, each with a legal deadline to chase. That's roughly {nf(hours)} hours.
          </Text>
        </View>
      </Reveal>
    </Step>
  )
}
