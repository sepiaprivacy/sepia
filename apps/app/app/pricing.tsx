import { useState } from 'react'
import { Linking, Platform, ScrollView, StyleSheet, View } from 'react-native'
import { Redirect, router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { comparison, FEATURES, HIGHLIGHT_LABEL, LIMITS, PACE_NOTE, PLANS, TESTING, type Cell, type Feature, type PlanInfo } from '@sepia/brand'
import type { BillingStatus } from '@sepia/contracts'
import { billing, PLAN_RANK, type BillablePlanId, type BillingPeriod, type Plan } from '../src/billing'
import { sourceHere, SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { LogoMark } from '../src/components/Logo'
import { COVERAGE_LABEL } from '../src/data/brokerFacts'
import { AUDIT_SITES } from '../src/data/fieldSites'
import { Badge, Card, Button, Notice, Segmented } from '../src/components/ui'
import { Text } from '../src/components/Text'
import { REPO_URL } from '../src/lib/links'
import { radius, space } from '../src/theme/tokens'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'
import { config } from '../src/lib/config'
import { useWaitlistClosed } from '../src/waitlist'

const PLAN_NAME: Record<BillablePlanId, string> = { free: 'Free audit', sepia: 'Sepia Privacy', family: 'Sepia Family' }
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/**
 * Public pricing page: the plans, everything each includes, and what Sepia cannot do yet. Also the web landing's
 * /pricing. The comparison with other services shows only once their figures were checked first-hand (@sepia/brand).
 * Signed in with billing live, it is also where you buy, change, restore and manage your plan, with the store's real
 * prices (useBilling). Otherwise the prices are the published ones from @sepia/brand.
 */
export default function Pricing() {
  // Hosted prices are for the hosted service. Someone running Sepia themselves pays nothing and is not shown them.
  if (config.mode === 'self') return <Redirect href="/plan" />
  return <HostedPricing />
}

function HostedPricing() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const groups = [...new Set(FEATURES.map((f) => f.group))]
  const b = useBilling()
  const closed = useWaitlistClosed()
  const [period, setPeriod] = useState<BillingPeriod>('yearly')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ tone: 'brand' | 'warn' | 'danger'; text: string } | null>(null)
  const store = new Map(b.plans.map((p) => [p.id, p]))
  const hasPrices = b.live && b.plans.some((p) => Object.keys(p.prices).length > 0)
  const current = b.status?.plan ?? 'free'
  const rivals = comparison(COVERAGE_LABEL)

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setNote(null)
    try {
      await fn()
    } catch (e) {
      setNote({ tone: 'danger', text: e instanceof Error ? e.message : 'Something went wrong. Try again.' })
    } finally {
      setBusy(null)
    }
  }

  const buy = (p: Plan | undefined, id: BillablePlanId) =>
    run(id, async () => {
      const res = await billing.purchase(id, period)
      if (!res.ok) {
        if (!res.cancelled) setNote({ tone: 'danger', text: res.message ?? 'The purchase did not go through.' })
        return
      }
      const s = await b.sync()
      setNote({ tone: 'brand', text: s.plan === id ? `${p?.name ?? PLAN_NAME[id]} is on. Your agent starts writing to brokers now.` : 'Thanks. Your purchase is being confirmed; this page updates in a moment.' })
    })

  const restore = () =>
    run('restore', async () => {
      const res = await billing.restore()
      if (!res.ok) return setNote({ tone: 'danger', text: res.message })
      const s = await b.sync()
      setNote({ tone: 'brand', text: s.plan !== 'free' ? `Restored: ${PLAN_NAME[s.plan]}.` : 'No purchases to restore on this account.' })
    })

  const choose = (p: PlanInfo) => {
    if (p.id === 'self') return void Linking.openURL(REPO_URL)
    if (b.live && b.signedIn && p.id !== 'free') return void buy(store.get(p.id), p.id)
    // Signed-in visitors are bounced from /register to the gate, which resumes wherever they are.
    router.push({ pathname: '/register', params: { intent: p.id === 'free' ? 'audit' : p.id === 'family' ? 'family' : 'protect' } })
  }

  return (
    <ScrollView style={{ backgroundColor: c.bg }} contentContainerStyle={{ paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.lg, alignItems: 'center' }}>
      <View style={{ width: '100%', maxWidth: 1100, gap: space.xxl }}>
        <View style={{ alignItems: 'center', gap: space.sm }}>
          <LogoMark size={36} />
          <Text variant="display" center>
            Search {AUDIT_SITES.length} people-search sites, free. Then Sepia writes to the brokers.
          </Text>
          <Text variant="body" tone="muted" center style={{ maxWidth: 620 }}>
            The free audit searches {AUDIT_SITES.length} people-search sites and shows what it finds, with screenshots. A site that turns the search away is shown as could not be read. Sepia Privacy then writes to every broker on its list that takes email, reads the replies and follows up on each request.
          </Text>
        </View>

        {b.signedIn && b.status?.mode === 'beta' ? <Notice icon="gift-outline">Every plan is free while we're in beta, letters to brokers included. When paid plans start, we'll ask first, and nothing already done is undone.</Notice> : null}
        {b.live && b.signedIn && b.status ? <YourPlan status={b.status} busy={busy} onManage={() => void run('manage', b.manage)} onRestore={() => void restore()} /> : null}
        {note ? <Notice tone={note.tone} icon={note.tone === 'brand' ? 'checkmark-circle-outline' : 'alert-circle-outline'}>{note.text}</Notice> : null}

        <View style={{ gap: space.md }}>
          {hasPrices ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: wide ? 'center' : 'flex-start', gap: space.md, flexWrap: 'wrap' }}>
              <Segmented label="Billing period" value={period} onChange={setPeriod} options={[{ id: 'yearly', label: 'Yearly' }, { id: 'monthly', label: 'Monthly' }]} />
              {period === 'yearly' ? <Badge label="Best value" tone="brand" /> : null}
            </View>
          ) : null}
          {/* A monthly plan works at a slower pace: said before anyone pays for one. */}
          {hasPrices && period === 'monthly' ? (
            <Text variant="caption" tone="muted" center={wide}>
              {PACE_NOTE}
            </Text>
          ) : null}
          <View style={{ flexDirection: wide ? 'row' : 'column', gap: space.md }}>
            {PLANS.map((p) => {
              const live = p.id !== 'self' ? store.get(p.id) : undefined
              const price = hasPrices && p.id !== 'free' && p.id !== 'self' ? live?.prices[period] : undefined
              const plain = ctaFor(p, b.live && b.signedIn ? b.status : null, period, !!price)
              // While sign-ups are closed these open the waitlist, so they say so.
              const cta = closed && !b.signedIn && p.id !== 'self' ? { ...plain, label: 'Join the waitlist' } : plain
              return (
                <Card key={p.id} style={[{ flex: 1, gap: space.sm }, p.highlight && { borderColor: c.ink, borderWidth: 2 }]}>
                  {p.highlight || (b.live && b.signedIn && current === p.id) ? (
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      {p.highlight ? (
                        <Text variant="micro" color={c.brand}>
                          {HIGHLIGHT_LABEL.toUpperCase()}
                        </Text>
                      ) : (
                        <View />
                      )}
                      {b.live && b.signedIn && current === p.id ? <Badge label="Your plan" tone="good" /> : null}
                    </View>
                  ) : null}
                  <Text variant="headline">{p.name}</Text>
                  {price ? (
                    <>
                      <Text variant="number" accessibilityLabel={`${price.price} per ${period === 'yearly' ? 'year' : 'month'}`}>
                        {price.price}
                        <Text variant="callout" tone="muted">
                          {period === 'yearly' ? ' /year' : ' /month'}
                        </Text>
                      </Text>
                      <Text variant="caption" tone="faint">
                        {period === 'yearly' ? (price.perMonth ? `${price.perMonth}/month, billed yearly` : 'billed yearly') : live?.prices.yearly ? `or ${live.prices.yearly.price}/year` : 'billed monthly'} · {p.people}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text variant="number">{p.price}</Text>
                      <Text variant="caption" tone="faint">
                        {p.priceNote} · {p.people}
                      </Text>
                    </>
                  )}
                  <Text variant="callout" tone="muted" style={{ flexGrow: 1 }}>
                    {p.tagline}
                  </Text>
                  <Button label={cta.label} variant={cta.disabled ? 'secondary' : p.highlight ? 'primary' : 'secondary'} disabled={cta.disabled} loading={busy === p.id} onPress={() => choose(p)} />
                </Card>
              )
            })}
          </View>
          {b.live && b.signedIn ? (
            <Text variant="caption" tone="faint" center>
              {Platform.OS === 'ios'
                ? 'Payment is charged to your Apple ID. Subscriptions renew automatically unless cancelled at least 24 hours before the end of the period; manage them in your App Store settings.'
                : Platform.OS === 'android'
                  ? 'Payment is charged to your Google account. Subscriptions renew automatically until cancelled in Google Play.'
                  : 'Payment is handled by our billing partner. Subscriptions renew automatically until cancelled; cancel any time from Manage subscription.'}{' '}
              One plan covers your account wherever you sign in.
            </Text>
          ) : null}
        </View>

        <View style={{ gap: space.md }}>
          <Text variant="title">What each plan includes</Text>
          <Text variant="caption" tone="faint">
            “{TESTING}” means built, but not yet proven on real sites.
          </Text>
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
          <Text variant="title">What Sepia can’t do yet</Text>
          <Card style={{ gap: space.md }}>
            {LIMITS.map((l) => (
              <Text key={l} variant="callout" tone="muted">
                {l}
              </Text>
            ))}
          </Card>
        </View>

        {rivals.length > 0 ? (
          <View style={{ gap: space.md }}>
            <Text variant="title">How Sepia Privacy compares</Text>
            <Card padded={false}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
                <View style={{ minWidth: 860, flex: 1 }}>
                  <Row header cells={['Service', 'Price per person / year', 'Coverage', 'Family', 'Rescans', 'Open source']} />
                  {rivals.map((x, i) => (
                    <Row key={x.name} strong={i === 0} cells={[x.name, x.price, x.coverage, x.family, x.rescans, x.openSource ? 'Yes' : 'No']} />
                  ))}
                </View>
              </ScrollView>
            </Card>
            <Text variant="caption" tone="faint">
              Read on each provider's own page: {rivals.filter((x) => x.source).map((x) => `${x.name} on ${x.checkedAt}`).join(', ')}. Plans change, so check their site.
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  )
}

/** The button on one plan card, given the signed-in account's plan (null: not signed in, or billing not live). */
function ctaFor(p: PlanInfo, s: BillingStatus | null, period: BillingPeriod, sellable: boolean): { label: string; disabled: boolean } {
  if (!s || p.id === 'self') return { label: p.cta, disabled: false }
  const id = p.id as BillablePlanId
  const current = s.plan
  if (id === 'free') return { label: current === 'free' ? 'Your plan' : 'Included', disabled: true }
  if (current === id && s.period === period) return { label: 'Your plan', disabled: true }
  // A plan is changed where it was bought: another store cannot replace it (it would charge twice).
  if (current !== 'free' && s.source && s.source !== sourceHere() && s.source !== 'promotional') return { label: `Change in ${SOURCE_NAME[s.source]}`, disabled: true }
  if (!sellable) return { label: 'Not available here yet', disabled: true }
  if (current === 'free') return { label: p.cta, disabled: false }
  if (current === id) return { label: `Switch to ${period}`, disabled: false }
  return { label: PLAN_RANK[id] > PLAN_RANK[current] ? `Upgrade to ${p.name}` : `Switch to ${p.name}`, disabled: false }
}

/** The account's plan: what it is, when it renews or ends, payment problems, and manage / restore. */
function YourPlan({ status: s, busy, onManage, onRestore }: { status: BillingStatus; busy: string | null; onManage: () => void; onRestore: () => void }) {
  const { c } = useTheme()
  const paid = s.plan !== 'free'
  const until = s.expiresAt ? day(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  let detail: string
  if (!paid) detail = s.coveredBy === 'household' ? "Covered by your household's Sepia Family plan." : s.status === 'refunded' ? 'Your plan was refunded. The free audit continues.' : s.status === 'expired' ? 'Your plan has ended. The free audit continues; choose a plan to start the letters again.' : 'The audit is free. Choose a plan to have Sepia write to the brokers on its list.'
  else if (s.status === 'billing_issue') detail = `A payment failed. Update it in ${SOURCE_NAME[s.source ?? 'other']}${until ? `: your plan stays on until ${until}` : ''}.`
  else if (s.status === 'cancelled' || s.status === 'paused' || !s.willRenew) detail = until ? `Ends ${until}. It will not renew.` : 'It will not renew.'
  else detail = `${s.period === 'monthly' ? 'Monthly' : 'Yearly'}${until ? `, renews ${until}` : ''} · billed through ${SOURCE_NAME[s.source ?? 'other']}.`
  const pending = s.pending ? `Changes to ${PLAN_NAME[s.pending.plan]}${s.pending.period ? `, ${s.pending.period}` : ''} at the next renewal.` : null
  return (
    <Card style={{ gap: space.md, borderColor: s.status === 'billing_issue' ? c.warn : c.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.md, flexWrap: 'wrap' }}>
        <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
          <Text variant="micro" tone="faint">
            YOUR PLAN
          </Text>
          <Text variant="headline">{PLAN_NAME[s.plan]}</Text>
          <Text variant="callout" tone={s.status === 'billing_issue' ? 'warn' : 'muted'}>
            {detail}
          </Text>
          {pending ? (
            <Text variant="caption" tone="faint">
              {pending}
            </Text>
          ) : null}
          {s.sandbox && paid ? (
            <Text variant="caption" tone="faint">
              Test purchase (sandbox): nobody was charged.
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', flexShrink: 1, maxWidth: '100%' }}>
          {paid || s.managementUrl ? <Button label="Manage subscription" icon="open-outline" variant="secondary" size="sm" loading={busy === 'manage'} onPress={onManage} /> : null}
          <Button label="Restore purchases" icon="refresh" variant="ghost" size="sm" loading={busy === 'restore'} onPress={onRestore} />
        </View>
      </View>
    </Card>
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
