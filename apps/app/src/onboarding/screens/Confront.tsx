import { View } from 'react-native'
import { Text } from '../../components/Text'
import { COVERAGE_LABEL, REGISTRY, TOP_DENIERS } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { firstName, nf, pct } from '../../lib/format'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

/**
 * What is known. No personal number and no quiz: nothing asked here could tell how many brokers hold a file on
 * someone, so the screen says that and shows only figures from the registry (src/data/brokerFacts.ts, generated).
 */
export function RevealScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const [a, b] = TOP_DENIERS
  return (
    <Step footer={<Cta label="So what can I do?" onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={`${first ? `${first}, here` : 'Here'} is what is known.`} highlight="what is known" />
        <Lead>
          Nobody can tell in advance how many brokers hold a file on {who.dep ? who.first : 'you'}, and Sepia will not guess. These numbers come from the brokers’ own filings.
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
