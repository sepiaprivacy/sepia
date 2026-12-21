import { Image, Linking, ScrollView, StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { COMPETITORS, FEATURES, PLANS, type Cell, type Feature, type PlanInfo } from '@sepia/brand'
import { Card, Button } from '../src/components/ui'
import { Text } from '../src/components/Text'
import { radius, space } from '../src/theme/tokens'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'

const REPO_URL = 'https://github.com/sepiaprivacy/sepia'

/** Public pricing page: the plans, everything each includes, and how Sepia compares. Also the web landing's /pricing. */
export default function Pricing() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const groups = [...new Set(FEATURES.map((f) => f.group))]

  const choose = (p: PlanInfo) => {
    if (p.id === 'self') void Linking.openURL(REPO_URL)
    // Signed-in visitors are bounced from /register to the gate, which resumes wherever they are.
    else router.push({ pathname: '/register', params: { intent: p.id === 'free' ? 'audit' : p.id === 'family' ? 'family' : 'protect' } })
  }

  return (
    <ScrollView style={{ backgroundColor: c.bg }} contentContainerStyle={{ paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.lg, alignItems: 'center' }}>
      <View style={{ width: '100%', maxWidth: 1100, gap: space.xxl }}>
        <View style={{ alignItems: 'center', gap: space.sm }}>
          <Image source={require('@sepia/brand/assets/sepia-writing.png')} style={{ width: 120, height: 120 }} accessibilityIgnoresInvertColors accessible={false} />
          <Text variant="display" center>
            Find out free. Pay to make it go away.
          </Text>
          <Text variant="body" tone="muted" center style={{ maxWidth: 620 }}>
            The audit shows every people-search site selling your details, with screenshots. Sepia Privacy then removes them, chases every broker on the legal clock, and keeps you removed.
          </Text>
        </View>

        <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.md }}>
          {PLANS.map((p) => (
            <Card key={p.id} style={[{ flex: 1, gap: space.sm }, p.highlight && { borderColor: c.ink, borderWidth: 2 }]}>
              {p.highlight && (
                <Text variant="micro" color={c.brand}>
                  MOST POPULAR
                </Text>
              )}
              <Text variant="headline">{p.name}</Text>
              <Text variant="number">{p.price}</Text>
              <Text variant="caption" tone="faint">
                {p.priceNote} · {p.people}
              </Text>
              <Text variant="callout" tone="muted" style={{ flexGrow: 1 }}>
                {p.tagline}
              </Text>
              <Button label={p.cta} variant={p.highlight ? 'primary' : 'secondary'} onPress={() => choose(p)} />
            </Card>
          ))}
        </View>

        <View style={{ gap: space.md }}>
          <Text variant="title">What each plan includes</Text>
          <Card padded={false}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
              <View style={{ minWidth: 720, flex: 1 }}>
                <Row header cells={['', ...PLANS.map((p) => p.name)]} />
                {groups.map((g) => (
                  <View key={g}>
                    <View style={{ paddingHorizontal: space.md, paddingTop: space.lg, paddingBottom: space.xs }}>
                      <Text variant="micro" tone="faint">
                        {g.toUpperCase()}
                      </Text>
                    </View>
                    {FEATURES.filter((f) => f.group === g).map((f) => (
                      <FeatureRow key={f.label} f={f} />
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          </Card>
        </View>

        <View style={{ gap: space.md }}>
          <Text variant="title">How Sepia Privacy compares</Text>
          <Card padded={false}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
              <View style={{ minWidth: 860, flex: 1 }}>
                <Row header cells={['Service', 'Price per person / year', 'Coverage', 'Family', 'Rescans', 'Open source']} />
                {COMPETITORS.map((x, i) => (
                  <Row key={x.name} strong={i === 0} cells={[x.name, x.price, x.coverage, x.family, x.rescans, x.openSource ? 'Yes' : 'No']} />
                ))}
              </View>
            </ScrollView>
          </Card>
          <Text variant="caption" tone="faint">
            Competitor details as reported by independent reviews in December 2026. Plans change, so check each provider's site.
          </Text>
        </View>
      </View>
    </ScrollView>
  )
}

function Row({ cells, header, strong }: { cells: string[]; header?: boolean; strong?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={[styles.row, { borderColor: c.line }, header && { backgroundColor: c.sunken }, strong && { backgroundColor: c.accentSoft }]}>
      {cells.map((cell, i) => (
        <View key={i} style={[styles.cell, i === 0 && styles.first]}>
          <Text variant={header ? 'caption' : i === 0 || strong ? 'bodyStrong' : 'callout'} tone={header ? 'muted' : 'ink'}>
            {cell}
          </Text>
        </View>
      ))}
    </View>
  )
}

function FeatureRow({ f }: { f: Feature }) {
  const { c } = useTheme()
  return (
    <View style={[styles.row, { borderColor: c.line }]}>
      <View style={[styles.cell, styles.first, { flexDirection: 'row', justifyContent: 'flex-start', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' }]}>
        <Text variant="callout">{f.label}</Text>
        {f.soon && (
          <View style={{ backgroundColor: c.sunken, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 1 }}>
            <Text variant="micro" tone="muted">
              COMING SOON
            </Text>
          </View>
        )}
      </View>
      {PLANS.map((p) => (
        <View key={p.id} style={[styles.cell, { alignItems: 'center' }]}>
          <Mark value={f.plans[p.id]} />
        </View>
      ))}
    </View>
  )
}

function Mark({ value }: { value: Cell }) {
  const { c } = useTheme()
  if (typeof value === 'string') return <Text variant="caption" center>{value}</Text>
  if (value) return <Ionicons name="checkmark" size={18} color={c.group.removed} accessibilityLabel="Included" />
  return (
    <Text variant="bodyStrong" color={c.faint} accessibilityLabel="Not included">
      —
    </Text>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth * 2 },
  cell: { flex: 1, paddingVertical: space.md, paddingHorizontal: space.md, justifyContent: 'center' },
  first: { flex: 2.4 },
})
