import { useState } from 'react'
import { Platform, View } from 'react-native'
import { router, Stack } from 'expo-router'
import type { BillingStatus } from '@sepia/contracts'
import { useAuditOnly } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { billing, PLAN_RANK, shortPrice, type PaidPlan } from '../src/billing'
import { sourceHere, sourceAt, SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { ArrowLink, Button, Loading, Notice, Section } from '../src/components/ui'
import { config } from '../src/lib/config'
import { longDate } from '../src/lib/format'
import { AUDIT_ONLY_NOTE } from '../src/lib/words'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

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
  if (s.status === 'billing_issue') return { headline: NAME[s.plan], detail: `A payment failed. Update it ${sourceAt(s.source ?? 'other')}${until ? `: your plan stays on until ${until}` : ''}.`, warn: true }
  if (s.status === 'cancelled' || s.status === 'paused' || !s.willRenew) return { headline: NAME[s.plan], detail: until ? `Canceled. It stays on until ${until} and does not renew.` : 'Canceled. It does not renew.' }
  return { headline: NAME[s.plan], detail: `${s.period === 'monthly' ? 'Monthly' : 'Yearly'}${until ? `, renews ${until}` : ''}. Billed through ${where}.` }
}

/**
 * Manage your plan: what you have, buying or changing one, restoring a purchase, and cancelling. All of it goes
 * through the billing seam (RevenueCat on every platform), and cancelling is one tap to the place it was bought.
 * Plans are sold by the year only. Self-hosted Sepia has no plans, and says so.
 */
export default function PlanScreen() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const b = useBilling()
  const auditOnly = useAuditOnly()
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
      const res = await billing.purchase(id)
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

  if (config.mode === 'self') {
    return (
      <Screen width="column" topInset={false} title="Plan">
        <Notice>You run Sepia yourself. There are no plans and nothing to pay{auditOnly ? `. ${AUDIT_ONLY_NOTE}` : ': everything the software can do is on. The cost is your own mailbox and your own AI key.'}</Notice>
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
  const hasPrices = b.live && b.plans.some((p) => p.yearly)

  return (
    <>
      <Stack.Screen options={{ title: 'Plan' }} />
      <Screen width="column" topInset={false} title="Your plan">
        {beta ? (
          <Section title="Free during the beta">
            <Text tone="muted">Removal is on for your account and nothing is charged. When paid plans start we ask first, and nothing already done is undone.</Text>
            <ArrowLink label="See what each plan will include" onPress={() => router.push('/pricing')} />
          </Section>
        ) : (
          <>
            <Section title={d.headline}>
              <Text tone={d.warn ? 'ink' : 'muted'}>{d.detail}</Text>
              {s.pending ? (
                <Text variant="callout" tone="muted">
                  Changes to {NAME[s.pending.plan]}
                  {s.pending.period ? `, ${s.pending.period}` : ''} at the next renewal.
                </Text>
              ) : null}
              <Text variant="callout" tone="muted">
                Removal (letters, forms and opt-outs) is {s.removal ? 'on' : 'off'} for this profile.
              </Text>
            </Section>
            {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}

            {s.coveredBy === 'household' ? null : (
              <Section title={paid ? 'Change plan' : 'Choose a plan'}>
                {elsewhere ? (
                  <Notice>This plan was bought {sourceAt(s.source!)}. Change it there, so you are not charged twice.</Notice>
                ) : !hasPrices ? (
                  <Notice tone="warn">Plans cannot be bought on this device yet. Your audit and everything already done stay as they are.</Notice>
                ) : (
                  <>
                    {(['sepia', 'family'] as const).map((id, i) => {
                      const p = store.get(id)
                      const price = p?.yearly
                      const current = s.plan === id && s.period === 'yearly'
                      // The same plan on another period (an older purchase): the yearly one replaces it.
                      const label = current ? 'Your plan' : !price ? 'Not available here yet' : !paid ? `Choose ${NAME[id]}` : s.plan === id ? 'Switch to yearly' : PLAN_RANK[id] > PLAN_RANK[s.plan] ? `Upgrade to ${NAME[id]}` : `Switch to ${NAME[id]}`
                      return (
                        <View key={id} style={{ gap: space.md, paddingBottom: space.xl, borderBottomWidth: i === 0 ? 1 : 0, borderBottomColor: c.line, marginBottom: i === 0 ? space.md : 0 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' }}>
                            <Text variant="bodyStrong">{NAME[id]}</Text>
                            <Text variant="number">
                              {price ? shortPrice(price.price) : (p?.price ?? '')}
                              {price ? (
                                <Text variant="micro" tone="muted">
                                  {'  '}per year
                                </Text>
                              ) : null}
                            </Text>
                          </View>
                          <Text variant="callout" tone="muted">
                            {p?.tagline} {p?.people && id === 'family' ? `${p.people}.` : ''}
                          </Text>
                          <Button label={label} variant={current || !price || (!paid && id === 'family') ? 'secondary' : 'primary'} disabled={current || !price} loading={busy === id} onPress={() => void buy(id)} style={{ alignSelf: 'flex-start' }} />
                        </View>
                      )
                    })}
                    <Text variant="caption" tone="muted">
                      {Platform.OS === 'ios'
                        ? 'Payment is charged to your Apple ID. A plan renews until you cancel it, at least 24 hours before the period ends.'
                        : Platform.OS === 'android'
                          ? 'Payment is charged to your Google account. A plan renews until you cancel it in Google Play.'
                          : 'A plan renews until you cancel it. You can cancel here at any time.'}
                    </Text>
                  </>
                )}
                <ArrowLink label="Compare every feature" onPress={() => router.push('/pricing')} />
              </Section>
            )}

            <Section title="Cancel">
              {paid || s.managementUrl ? (
                <>
                  <Text variant="callout" tone="muted">
                    Canceling takes one step, {sourceAt(s.source ?? sourceHere())}, where the plan was bought. It stays on until the period you paid for ends. What Sepia already did stays done, and your letters and proof stay yours to export.
                  </Text>
                  <Button label="Manage or cancel subscription" size="sm" variant="secondary" loading={busy === 'manage'} onPress={() => void run('manage', b.manage)} style={{ alignSelf: 'flex-start' }} />
                </>
              ) : (
                <Text variant="callout" tone="muted">
                  You have no subscription, so there is nothing to cancel.
                </Text>
              )}
            </Section>
            <Section title="Restore">
              <Text variant="callout" tone="muted">
                Bought a plan before, on another device or after reinstalling? Restore it to this account.
              </Text>
              <Button label="Restore purchases" size="sm" variant="secondary" loading={busy === 'restore'} onPress={() => void restore()} style={{ alignSelf: 'flex-start' }} />
            </Section>
          </>
        )}
      </Screen>
    </>
  )
}
