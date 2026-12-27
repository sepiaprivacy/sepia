import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { Platform, View, type ScrollView } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { ADDED_PRICE, AI_LIMIT_LINE, noExtras, PLANS, SOME_SITES, TESTING } from '@sepia/brand'
import type { BillingStatus } from '@sepia/contracts'
import { useAuditOnly, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { CodeField } from '../src/billing/CodeField'
import { BILLING_PAGE, billedBy, buys, changeNote, coveredByOthers, leftoverNote, manages, nameOf, paidPeople, paymentFailed, planStep, renewalUnpaid, renewsAt, settleNote, stepLabel, toSettle, WEB_CLOSED, type SizeRow } from '../src/billing/offer'
import { PeoplePicker } from '../src/billing/PeoplePicker'
import type { Outcome } from '../src/billing/purchase'
import { rules } from '../src/billing/rules'
import { SaleTerms } from '../src/billing/SaleTerms'
import { sourceHere, sourceAt, SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { ArrowLink, Button, Loading, Notice, Section } from '../src/components/ui'
import { config } from '../src/lib/config'
import { longDate } from '../src/lib/format'
import { AUDIT_ONLY_NOTE, codePlanLine, NOT_FOR_SALE, NOT_IN_THIS_APP } from '../src/lib/words'
import { useProfile } from '../src/profile/ProfileProvider'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/** In plain words: what the account has now and until when. */
function describe(s: BillingStatus, noPlace: boolean): { headline: string; detail: string; warn?: boolean } {
  const until = s.expiresAt ? longDate(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  const where = SOURCE_NAME[s.source ?? 'other']
  if (s.plan === 'free') {
    if (coveredByOthers(s)) return { headline: 'Covered by your household', detail: "Removal is on for you: you have a place on your household's plan. The person who owns the household manages it." }
    if (noPlace) return { headline: 'No place on the plan', detail: "Your household's plan has no place for you right now. Nothing new is sent for you, and what brokers answer is still filed. The person who owns the household can add people to the plan, or you choose one of your own.", warn: true }
    if (renewalUnpaid(s)) return { headline: 'Your plan has stopped', detail: 'Its renewal has not been paid. The free audit continues. Nothing more is sent to brokers until the payment goes through.', warn: true }
    if (s.status === 'expired') return { headline: 'No plan', detail: `${s.source !== 'code' ? 'Your plan' : rules.codes ? 'The free plan from your code' : 'Your free plan'} has ended. The free audit continues. Nothing more is sent to brokers until you have a plan again.`, warn: true }
    if (s.status === 'refunded') return { headline: 'No plan', detail: 'Your plan was refunded. The free audit continues.' }
    return { headline: 'Free audit', detail: 'Sepia searches people-search sites and shows what it finds. It sends no letters and no opt-outs. Removal needs a plan.' }
  }
  if (s.source === 'code') return { headline: nameOf(s.people), detail: codePlanLine(s, rules.codes), warn: s.bought?.status === 'billing_issue' }
  if (s.status === 'billing_issue') return { headline: nameOf(s.people), detail: paymentFailed(s, Platform.OS, sourceAt(s.source ?? 'other')), warn: true }
  if (s.status === 'cancelled' || s.status === 'paused' || !s.willRenew) return { headline: nameOf(s.people), detail: until ? `Canceled. It stays on until ${until} and does not renew.` : 'Canceled. It does not renew.' }
  return { headline: nameOf(s.people), detail: `${s.period === 'monthly' ? 'Monthly' : 'Yearly'}${until ? `, renews ${until}` : ''}. Billed through ${where}.` }
}

/**
 * Manage your plan: what you have, buying or changing one, restoring a purchase, and cancelling. All of it goes
 * through the billing seam (RevenueCat on every platform), and the way to cancel is one tap away (a web plan: Stripe's page).
 * There is one plan, sold by the year, for as many people as are added to it. Self-hosted Sepia has no plans, and says so. What each store lets its app show is in
 * src/billing/rules.ts.
 */
export default function PlanScreen() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const b = useBilling({ store: true })
  const { household, meMember } = useProfile()
  const asked = Number(useLocalSearchParams<{ people?: string }>().people)
  const [picked, pick] = useState<number | null>(null)
  const auditOnly = useAuditOnly()
  const me = useMe()
  const [busy, setBusy] = useState<string | null>(null)
  const [note, show] = useState<Pick<Outcome, 'tone' | 'text' | 'people'> | null>(null)
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  /** The answer stands at the top, and the button that asked can be at the foot of the page. */
  const setNote = (next: typeof note) => {
    show(next)
    if (next) scroll.current?.scrollTo({ y: 0, animated: true })
  }
  // A size that was bought is the one to start from next time.
  useEffect(() => pick(null), [b.status?.people])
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
  const buy = (people: number) => run('buy', async () => setNote(await b.buy(people)))
  const restore = () => run('restore', async () => setNote(await b.restore()))

  if (config.mode === 'self') {
    return (
      <Screen width="column" topInset={false} title="Plan">
        <Notice>You run Sepia yourself. There are no plans and nothing to pay{auditOnly ? `. ${AUDIT_ONLY_NOTE}` : ': everything the software can do is on. The cost is your own mailbox and your own AI key.'}</Notice>
      </Screen>
    )
  }
  const s = b.status
  if (!s || b.loading) return <Loading label="Loading your plan" />
  const d = describe(s, meMember?.covered === false)
  const beta = s.mode === 'beta'
  const paid = s.plan !== 'free'
  const mine = paidPeople(s)
  const rows = b.prices
  // Where to start: what the link asked for ("add a person" on the household's page), else what they have, else one person.
  const start = rows.find((r) => r.people === asked)?.people ?? (mine || (s.source === 'code' ? s.people : 0) || 1)
  const people = picked ?? (rows.some((r) => r.people === start) ? start : (rows[0]?.people ?? 1))
  const row = rows.find((r) => r.people === people)
  const step = planStep(people, s, { here: sourceHere(), sellable: b.live && b.sizes.some((x) => x.people === people) })
  /** Everybody who is set up, to say who would have no place on a smaller plan. */
  const setUp = household && meMember?.role === 'owner' ? household.members.filter((m) => m.status === 'active').length : 1
  // A plan is changed where it was bought: buying it again in another store would charge twice.
  const open = mine ? null : toSettle(s, sourceHere())
  const elsewhere = step === 'elsewhere' || planStep(1, s, { here: sourceHere(), sellable: true }) === 'elsewhere'
  /** Something renews somewhere, also behind a plan from a code. */
  const subscribed = (paid && s.source !== 'code' && s.source !== 'promotional') || !!s.bought || !!s.managementUrl || !!s.stillBilled
  const leftover = mine ? leftoverNote(s) : null

  return (
    <>
      <Stack.Screen options={{ title: 'Plan' }} />
      <Screen scrollRef={scroll} width="column" topInset={false} title="Your plan">
        {beta ? (
          <Section title="Free during the beta">
            <Text tone="muted">Removal is on for your account and nothing is charged. When paid plans start we ask first, and nothing already done is undone.</Text>
            <ArrowLink label="See what the plan will include" onPress={() => router.push('/pricing')} />
          </Section>
        ) : (
          <>
            <Section title={d.headline}>
              <Text tone={d.warn ? 'ink' : 'muted'}>{d.detail}</Text>
              {s.pending ? (
                <Text variant="callout" tone="muted">
                  Changes to {nameOf(s.pending.people)}
                  {s.pending.period === 'monthly' ? ', monthly' : ''} at the next renewal.
                </Text>
              ) : null}
              <Text variant="callout" tone="muted">
                Removal (letters, forms and opt-outs) is {s.removal ? 'on' : 'off'} for this profile.
              </Text>
              {/* A plan alone sends nothing: the letters still need a signature and an approval. */}
              {/* More places than people: the next thing to do is to name somebody. */}
              {s.people > 1 && setUp < s.people && me.data?.customer?.onboardingStep === 'done' ? <ArrowLink label={household ? 'Add the people it covers' : 'Set up the people it covers'} onPress={() => router.push('/people')} /> : null}
              {s.removal && me.data?.customer && me.data.customer.onboardingStep !== 'done' ? <Button label="Go on with setup" onPress={() => router.push({ pathname: '/onboarding', params: { plan: 'seen' } })} style={{ alignSelf: 'flex-start' }} /> : null}
            </Section>
            {note && (note.people === undefined || note.people === s.people) ? <Notice tone={note.tone}>{note.text}</Notice> : null}
            {leftover ? <Notice tone="warn">{leftover}</Notice> : null}

            {/* A code works beside a store too. On a plan that was bought it would give nothing, so it is not asked for. */}
            {!rules.codes || coveredByOthers(s) || (paid && s.source !== 'code') ? null : (
              <Section title={s.source === 'code' && paid ? 'Another code' : 'Use a code'}>
                <Text variant="callout" tone="muted">
                  A code turns on a plan, free, for a set time. It does not renew, and nothing is charged.{b.byCode && !paid ? ' For now we give codes to a limited number of people.' : ''}
                </Text>
                <CodeField onUsed={(next) => setNote({ tone: 'brand', text: next.people && next.plan !== 'free' ? 'Your code worked. The plan above is on.' : 'Your code was used.' })} />
              </Section>
            )}
            {/* On a plan from a code, with nothing for sale, there is nothing to change to. */}
            {coveredByOthers(s) || ((b.byCode || b.shut) && paid) ? null : (
              <Section title={b.byCode || b.shut || open ? 'The plan' : mine ? 'Change how many people' : 'Choose how many people'}>
                {b.byCode ? (
                  <>
                    <Text>{NOT_FOR_SALE}</Text>
                    <PriceList rows={rows} />
                  </>
                ) : b.shut ? (
                  <Text>{NOT_IN_THIS_APP}</Text>
                ) : open ? (
                  <Notice tone="warn" action={manages(step) ? <Button label={stepLabel(step, people)} size="sm" variant="secondary" loading={busy === 'manage'} onPress={() => void run('manage', b.manage)} style={{ alignSelf: 'flex-start' }} /> : undefined}>
                    {settleNote(open, sourceHere())}
                  </Notice>
                ) : elsewhere ? (
                  <Notice>{b.managing.text || `This plan was bought ${sourceAt(billedBy(s) ?? 'other')}. Change it there, so you are not charged twice.`}</Notice>
                ) : b.closed && (buys(step) || step === 'unavailable') ? (
                  <Notice tone="warn">{WEB_CLOSED}</Notice>
                ) : b.unreachable ? (
                  <Notice tone="warn" action={<Button label="Try again" size="sm" variant="secondary" onPress={b.retry} style={{ alignSelf: 'flex-start' }} />}>
                    The prices could not be read from {SOURCE_NAME[sourceHere()]}. Your audit and everything already done stay as they are.
                  </Notice>
                ) : !row || !b.live ? (
                  <Notice tone="warn">Plans cannot be bought on this device yet. Your audit and everything already done stay as they are.</Notice>
                ) : (
                  <>
                    <Text variant="callout" tone="muted">
                      {plan.tagline} {noExtras(Platform.OS === 'web' ? TESTING : SOME_SITES)}
                    </Text>
                    <PeoplePicker rows={rows} people={people} onChange={pick} disabled={!!busy} now={mine} />
                    {/* The one step that changes something comes first, and what to know about it after. */}
                    {step === 'portal' ? <Button label={stepLabel(step, people, mine)} loading={busy === 'manage'} onPress={() => void run('manage', b.manage)} style={{ alignSelf: 'flex-start' }} /> : null}
                    {changeNote(step, people, s, Platform.OS, setUp) ? (
                      <Text variant="callout" tone="muted">
                        {changeNote(step, people, s, Platform.OS, setUp)}
                      </Text>
                    ) : null}
                    {/* A button only where it does something. The rest is said in words. */}
                    {buys(step) ? (
                      <View style={{ gap: space.sm }}>
                        <Button label={stepLabel(step, people, mine)} variant={paid && step !== 'more' ? 'secondary' : 'primary'} disabled={!!busy && busy !== 'buy'} loading={busy === 'buy'} onPress={() => void buy(people)} style={{ alignSelf: 'flex-start' }} />
                        <Text variant="caption" tone="muted">
                          {renewsAt(b.sizes.find((x) => x.people === people)?.price ?? row.total, Platform.OS)} {AI_LIMIT_LINE}
                        </Text>
                      </View>
                    ) : step === 'mine' || step === 'portal' ? null : (
                      <Text variant="micro">{stepLabel(step, people, mine)}</Text>
                    )}
                    {buys(step) ? <SaleTerms /> : null}
                  </>
                )}
                {b.shut ? null : <ArrowLink label="Everything in the plan" onPress={() => router.push('/pricing')} />}
              </Section>
            )}

            {/* Without a store there is nothing to cancel or to restore, unless a plan was bought in another one. */}
            {(b.byCode || b.shut) && !subscribed ? null : (
              <>
                <Section title="Cancel">
                  {subscribed && !b.managing.button ? (
                    <Text variant="callout" tone="muted">
                      {b.managing.text}{open ? '' : ' The plan stays on until the period you bought ends.'} What Sepia already did stays done, and your letters and proof stay yours to export.
                    </Text>
                  ) : subscribed ? (
                    <>
                      <Text variant="callout" tone="muted">
                        {billedBy(s) === 'web' ? `You cancel on the billing page, whenever you like. ${BILLING_PAGE} You can also cancel at link.com with that address.` : `Canceling takes one step, ${sourceAt(billedBy(s) && billedBy(s) !== 'code' ? billedBy(s)! : sourceHere())}, where the plan was bought.`}{open ? '' : ' It stays on until the period you paid for ends.'} What Sepia already did stays done, and your letters and proof stay yours to export.
                      </Text>
                      <Button label="Manage or cancel subscription" size="sm" variant="secondary" loading={busy === 'manage'} onPress={() => void run('manage', b.manage)} style={{ alignSelf: 'flex-start' }} />
                    </>
                  ) : (
                    <Text variant="callout" tone="muted">
                      You have no subscription, so there is nothing to cancel.
                    </Text>
                  )}
                </Section>
                {Platform.OS === 'web' || b.live ? (
                  <Section title="Restore">
                    <Text variant="callout" tone="muted">
                      Bought a plan before, on another device or after reinstalling? Restore it to this account.
                      {Platform.OS === 'web' ? '' : ` A plan covers one Sepia account at a time. If another account has the plan of this ${Platform.OS === 'ios' ? 'Apple Account' : 'Google account'}, it moves to this one.`}
                    </Text>
                    <Button label="Restore purchases" size="sm" variant="secondary" disabled={!!busy && busy !== 'restore'} loading={busy === 'restore'} onPress={() => void restore()} style={{ alignSelf: 'flex-start' }} />
                  </Section>
                ) : null}
              </>
            )}
          </>
        )}
      </Screen>
    </>
  )
}

const plan = PLANS.find((p) => p.id === 'sepia')!

/** What the plan does, with the published prices where they may be shown. No button: nothing is for sale. */
function PriceList({ rows }: { rows: readonly SizeRow[] }) {
  const { c } = useTheme()
  const price = (label: string, amount: string) => (
    <View key={label} style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
      <Text variant="callout" tone="muted" style={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Text variant="micro">{amount}</Text>
    </View>
  )
  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: space.xs }}>
        <Text variant="bodyStrong">{plan.name}</Text>
        <Text variant="callout" tone="muted">
          {plan.tagline} {plan.people}.
        </Text>
      </View>
      {rows[0] ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
          {price('One person', plan.price.replace('/year', ' per year'))}
          {price('Each person you add', ADDED_PRICE.replace('/year', ' per year'))}
          {rows.slice(1).map((r) => price(`${r.people} people`, `${r.total} per year`))}
        </View>
      ) : null}
    </View>
  )
}
