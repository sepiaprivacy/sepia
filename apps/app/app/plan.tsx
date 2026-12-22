import { useState } from 'react'
import { Platform, View } from 'react-native'
import { router, Stack } from 'expo-router'
import type { BillingStatus } from '@sepia/contracts'
import { useAuthGate } from '../src/auth/guard'
import { billing, PLAN_RANK, type BillingPeriod, type PaidPlan } from '../src/billing'
import { sourceHere, SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Button, Card, Loading, Notice, SectionTitle, Segmented } from '../src/components/ui'
import { config } from '../src/lib/config'
import { longDate } from '../src/lib/format'
import { space } from '../src/theme/tokens'
import { useTheme } from '../src/theme/ThemeProvider'

const NAME: Record<'free' | PaidPlan, string> = { free: 'Free audit', sepia: 'Sepia Privacy', family: 'Sepia Family' }

/** In plain words: what the account has now and until when. */
function describe(s: BillingStatus): { headline: string; detail: string; warn?: boolean } {
  const until = s.expiresAt ? longDate(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  const where = SOURCE_NAME[s.source ?? 'other']
  if (s.plan === 'free') {
    if (s.coveredBy === 'household') return { headline: 'Covered by your household', detail: "Removal is on for you through your household's Sepia Family plan. The person who owns the household manages it." }
    if (s.status === 'expired') return { headline: 'No plan', detail: 'Your plan has ended. The free audit continues. Nothing more is sent to brokers until you choose a plan again.', warn: true }
    if (s.status === 'refunded') return { headline: 'No plan', detail: 'Your plan was refunded. The free audit continues.' }
    return { headline: 'Free audit', detail: 'Sepia searches people-search sites and shows what it finds. It sends no letters and no opt-outs. Removal needs a plan.' }
  }
  if (s.status === 'billing_issue') return { headline: NAME[s.plan], detail: `A payment failed. Update it in ${where}${until ? `: your plan stays on until ${until}` : ''}.`, warn: true }
  if (s.status === 'cancelled' || s.status === 'paused' || !s.willRenew) return { headline: NAME[s.plan], detail: until ? `Cancelled. It stays on until ${until} and does not renew.` : 'Cancelled. It does not renew.' }
  return { headline: NAME[s.plan], detail: `${s.period === 'monthly' ? 'Monthly' : 'Yearly'}${until ? `, renews ${until}` : ''}. Billed through ${where}.` }
}

/**
 * Manage your plan: what you have, buying or changing one, restoring a purchase, and cancelling. All of it goes
 * through the billing seam (RevenueCat on every platform), and cancelling is one tap to the place it was bought.
 * Self-hosted Sepia has no plans, and says so.
 */
export default function PlanScreen() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const b = useBilling()
  const [period, setPeriod] = useState<BillingPeriod>('yearly')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ tone: 'brand' | 'danger'; text: string } | null>(null)
  if (gate) return gate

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
  const buy = (id: PaidPlan) =>
    run(id, async () => {
      const res = await billing.purchase(id, period)
      if (!res.ok) {
        if (!res.cancelled) setNote({ tone: 'danger', text: res.message ?? 'The purchase did not go through. Nothing was charged.' })
        return
      }
      const s = await b.sync()
      setNote({ tone: 'brand', text: s.plan === id ? `${NAME[id]} is on. Removal starts now.` : 'Thanks. Your purchase is being confirmed. This page updates in a moment.' })
    })
  const restore = () =>
    run('restore', async () => {
      const res = await billing.restore()
      if (!res.ok) return setNote({ tone: 'danger', text: res.message })
      const s = await b.sync()
      setNote({ tone: 'brand', text: s.plan !== 'free' ? `Restored: ${NAME[s.plan]}.` : 'No purchase was found for this account.' })
    })

  const back = <Button label="Back" variant="secondary" size="sm" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />
  if (config.mode === 'self') {
    return (
      <Screen width="column" title="Plan" right={back}>
        <Notice icon="server-outline">You run Sepia yourself. There are no plans and nothing to pay: everything the software can do is on. The cost is your own mailbox and your own AI key.</Notice>
      </Screen>
    )
  }
  const s = b.status
  if (!s || b.loading) return <Loading label="Loading your plan" />
  const d = describe(s)
  const beta = s.mode === 'beta'
  const paid = s.plan !== 'free'
  // A plan is changed where it was bought: buying it again in another store would charge twice.
  const elsewhere = paid && !!s.source && s.source !== sourceHere() && s.source !== 'promotional'
  const store = new Map(b.plans.map((p) => [p.id, p]))
  const hasPrices = b.live && b.plans.some((p) => Object.keys(p.prices).length > 0)

  return (
    <>
      <Stack.Screen options={{ title: 'Plan' }} />
      <Screen width="column" title="Your plan" right={back}>
        {beta ? (
          <>
            <Card style={{ gap: space.sm }}>
              <Text variant="headline">Free during the beta</Text>
              <Text tone="muted">Removal is on for your account and nothing is charged. When paid plans start we ask first, and nothing already done is undone.</Text>
            </Card>
            <Button label="See what each plan will include" variant="secondary" icon="open-outline" onPress={() => router.push('/pricing')} style={{ alignSelf: 'flex-start' }} />
          </>
        ) : (
          <>
            <Card style={{ gap: space.sm, borderColor: d.warn ? c.warn : c.line }}>
              <Text variant="micro" tone="faint">
                NOW
              </Text>
              <Text variant="headline">{d.headline}</Text>
              <Text tone={d.warn ? 'warn' : 'muted'}>{d.detail}</Text>
              {s.pending ? (
                <Text variant="caption" tone="faint">
                  Changes to {NAME[s.pending.plan]}
                  {s.pending.period ? `, ${s.pending.period}` : ''} at the next renewal.
                </Text>
              ) : null}
              <Text variant="caption" tone="faint">
                Removal (letters, forms and opt-outs) is {s.removal ? 'on' : 'off'} for this profile.
              </Text>
            </Card>
            {note ? <Notice tone={note.tone} icon={note.tone === 'brand' ? 'checkmark-circle-outline' : 'alert-circle-outline'}>{note.text}</Notice> : null}

            {s.coveredBy === 'household' ? null : (
              <View>
                <SectionTitle title={paid ? 'Change plan' : 'Choose a plan'} />
                {elsewhere ? (
                  <Notice icon="swap-horizontal-outline">This plan was bought in {SOURCE_NAME[s.source!]}. Change it there, so you are not charged twice.</Notice>
                ) : !hasPrices ? (
                  <Notice tone="warn" icon="alert-circle-outline">
                    Plans cannot be bought on this device yet. Your audit and everything already done stay as they are.
                  </Notice>
                ) : (
                  <View style={{ gap: space.md }}>
                    <Segmented label="Billing period" value={period} onChange={setPeriod} options={[{ id: 'yearly', label: 'Yearly' }, { id: 'monthly', label: 'Monthly' }]} />
                    {(['sepia', 'family'] as const).map((id) => {
                      const p = store.get(id)
                      const price = p?.prices[period]
                      const current = s.plan === id && s.period === period
                      const label = current ? 'Your plan' : !price ? 'Not available here yet' : !paid ? `Choose ${NAME[id]}` : s.plan === id ? `Switch to ${period}` : PLAN_RANK[id] > PLAN_RANK[s.plan] ? `Upgrade to ${NAME[id]}` : `Switch to ${NAME[id]}`
                      return (
                        <Card key={id} style={{ gap: space.sm }}>
                          <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' }}>
                            <Text variant="headline">{NAME[id]}</Text>
                            <Text variant="bodyStrong">{price ? `${price.price}${period === 'yearly' ? ' / year' : ' / month'}` : (p?.price ?? '')}</Text>
                          </View>
                          <Text variant="callout" tone="muted">
                            {p?.tagline} {p?.people ? `· ${p.people}` : ''}
                          </Text>
                          <Button label={label} variant={current || !price ? 'secondary' : 'primary'} disabled={current || !price} loading={busy === id} onPress={() => void buy(id)} style={{ alignSelf: 'flex-start' }} />
                        </Card>
                      )
                    })}
                    <Text variant="caption" tone="faint">
                      {Platform.OS === 'ios'
                        ? 'Payment is charged to your Apple ID. A plan renews until you cancel it, at least 24 hours before the period ends.'
                        : Platform.OS === 'android'
                          ? 'Payment is charged to your Google account. A plan renews until you cancel it in Google Play.'
                          : 'A plan renews until you cancel it. You can cancel here at any time.'}
                    </Text>
                  </View>
                )}
              </View>
            )}

            <View>
              <SectionTitle title="Cancel, restore" />
              <Card style={{ gap: space.md }}>
                {paid || s.managementUrl ? (
                  <>
                    <Text variant="callout" tone="muted">
                      Cancelling takes one step, in {SOURCE_NAME[s.source ?? sourceHere()]}, where the plan was bought. It stays on until the period you paid for ends. What Sepia already did stays done, and your letters and proof stay yours to export.
                    </Text>
                    <Button label="Manage or cancel subscription" icon="open-outline" variant="secondary" loading={busy === 'manage'} onPress={() => void run('manage', b.manage)} style={{ alignSelf: 'flex-start' }} />
                  </>
                ) : (
                  <Text variant="callout" tone="muted">
                    You have no subscription, so there is nothing to cancel.
                  </Text>
                )}
                <Text variant="callout" tone="muted">
                  Bought a plan before, on another device or after reinstalling? Restore it to this account.
                </Text>
                <Button label="Restore purchases" icon="refresh" variant="ghost" loading={busy === 'restore'} onPress={() => void restore()} style={{ alignSelf: 'flex-start' }} />
              </Card>
            </View>
            <Button label="Compare every feature" variant="ghost" size="sm" icon="open-outline" onPress={() => router.push('/pricing')} style={{ alignSelf: 'flex-start' }} />
          </>
        )}
      </Screen>
    </>
  )
}
