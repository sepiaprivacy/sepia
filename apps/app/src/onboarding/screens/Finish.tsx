import { useEffect, useState } from 'react'
import { Image, Platform, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { FEATURES, HIGHLIGHT_LABEL, phoneAppsSoon } from '@sepia/brand'
import { Text } from '../../components/Text'
import { Button, Notice } from '../../components/ui'
import { Sepia } from '../../guide/Sepia'
import { billing, type BillablePlanId } from '../../billing'
import { useBilling } from '../../billing/useBilling'
import { AUDIT_SITES } from '../../data/fieldSites'
import { firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { enablePush } from '../../lib/push'
import { useLayout, useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Cta, Headline, Lead, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const APP_ICON = require('../../../assets/icon.png')

function MockNotification({ title, body, delay }: { title: string; body: string; delay: number }) {
  const { c } = useTheme()
  return (
    <Reveal delay={delay}>
      <View style={{ flexDirection: 'row', gap: space.md, padding: space.md, borderRadius: radius.lg, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
        <Image source={APP_ICON} style={{ width: 36, height: 36, borderRadius: 9 }} accessible={false} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text variant="caption" style={{ fontWeight: '700' }}>
              Sepia
            </Text>
            <Text variant="caption" tone="faint">
              now
            </Text>
          </View>
          <Text variant="callout" style={{ fontWeight: '600' }}>
            {title}
          </Text>
          <Text variant="caption" tone="muted">
            {body}
          </Text>
        </View>
      </View>
    </Reveal>
  )
}

export function NotificationsScreen({ ctl }: { ctl: OnboardingController }) {
  const [busy, setBusy] = useState(false)
  const web = Platform.OS === 'web'
  const done = ctl.data.notifications
  const enable = async () => {
    setBusy(true)
    try {
      const result = await enablePush()
      ctl.update({ notifications: result === 'granted' ? 'granted' : 'denied' })
      if (result === 'granted') haptics.success()
      ctl.next()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Step
      footer={
        web ? (
          <Cta label="Continue" onPress={ctl.next} />
        ) : (
          <>
            <Cta label={done === 'granted' ? 'Notifications are on' : 'Turn on notifications'} icon="notifications-outline" loading={busy} onPress={() => void enable()} />
            <SecondaryCta
              label="Not now"
              onPress={() => {
                ctl.update({ notifications: 'skipped' })
                ctl.next()
              }}
            />
          </>
        )
      }
    >
      <Sepia pose="envelope" size={96} />
      <View style={{ gap: space.md }}>
        <Headline text="I'll tap you on the shoulder, rarely." highlight="rarely" />
        <Lead>
          {web
            ? `In the browser there are no alerts yet. Open Sepia to see whether your agent has a question for you.${phoneAppsSoon() ? ' Phone apps with notifications are not out yet.' : ''}`
            : 'Only when your agent has a question that needs you.'}
        </Lead>
      </View>
      <View style={{ gap: space.sm }}>
        <MockNotification delay={200} title="Is this you on Fabrikam People Search?" body="Fabrikam People Search lists Jordan Kim, 41 (Oakland, CA). Name matches. Lists your city." />
        <MockNotification delay={600} title="Northwind Data sent a reply that needs you" body="A reply needs a person to read it." />
      </View>
      <Text variant="caption" tone="faint">
        Examples of the questions your agent asks. The names are made up.
      </Text>
    </Step>
  )
}

/** What each plan adds, from the shared feature table. */
function highlights(id: BillablePlanId): string[] {
  if (id === 'free') return FEATURES.filter((f) => f.group === 'See it' && f.plans.free === true && !f.soon).slice(0, 3).map((f) => f.label)
  if (id === 'family') return ['Everything in Sepia Privacy', 'Up to 4 people, each with their own agent', 'Children and adults you care for']
  return FEATURES.filter((f) => f.group === 'Remove it' && f.plans.sepia === true && f.plans.free === false)
    .slice(0, 3)
    .map((f) => f.label)
}

/**
 * The plans, presented properly, from @sepia/brand. During the beta every plan is free; with billing live the paid
 * plans are bought here through the store (`billing`: RevenueCat on every platform), at the store's yearly price.
 * Choosing Sepia Family leads into creating the household after onboarding.
 */
export function PlanScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const { plans, kind, sync } = useBilling()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = ctl.data.plan ?? 'sepia'
  const plan = plans.find((p) => p.id === chosen)
  const beta = kind === 'beta'
  return (
    <Step
      footer={
        <Cta
          label={!plan ? 'Continue' : chosen === 'family' ? `Continue with ${plan.name}` : beta ? `Continue with ${plan.name}, free` : `Choose ${plan.name}`}
          loading={busy}
          disabled={!plan}
          onPress={async () => {
            if (!plan) return
            setBusy(true)
            setError(null)
            try {
              const res = await billing.purchase(plan.id)
              if (res.ok && !beta && plan.id !== 'free') await sync().catch(() => null)
              if (res.ok) {
                ctl.update({ plan: plan.id })
                ctl.next()
              } else if (!res.cancelled) setError(res.message ?? 'The purchase did not go through.')
            } catch (e) {
              setError(e instanceof Error ? e.message : 'The purchase did not go through.')
            } finally {
              setBusy(false)
            }
          }}
        />
      }
    >
      <View style={{ gap: space.md }}>
        <Headline text="Choose your plan." highlight="your plan" />
        <Lead>{beta ? "Every plan is free while we're in beta. When paid plans start, we'll ask first, and nothing already done is undone." : 'Start with the free audit, or have Sepia write to the brokers on its list. Change or cancel any time.'}</Lead>
      </View>
      <View style={{ gap: space.md }} role="radiogroup" accessibilityLabel="Plans">
        {plans.map((p) => {
          const on = p.id === chosen
          return (
            <Pressable
              key={p.id}
              role="radio"
              aria-checked={on}
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${p.name}, ${p.price}, ${p.priceNow ?? ''}. ${p.tagline}`}
              onPress={() => {
                haptics.select()
                ctl.update({ plan: p.id })
              }}
              style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                borderRadius: radius.lg,
                borderWidth: on ? 2 : 1,
                borderColor: on ? c.ink : hovered ? c.lineStrong : c.line,
                backgroundColor: on ? c.surface : c.surface,
                padding: space.lg - (on ? 1 : 0),
                gap: space.md,
              })}
            >
              <View style={{ flexDirection: wide ? 'row' : 'row', alignItems: 'flex-start', gap: space.md }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
                    <Text variant="headline">{p.name}</Text>
                    {p.highlight ? (
                      <View style={{ backgroundColor: c.brandSoft, borderRadius: radius.sm, paddingHorizontal: 7, paddingVertical: 2 }}>
                        <Text variant="micro" tone="brand" style={{ textTransform: 'uppercase' }}>
                          {HIGHLIGHT_LABEL}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text variant="callout" tone="muted">
                    {p.tagline} · {p.people}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text variant="headline" style={beta && p.id !== 'free' ? { textDecorationLine: 'line-through', color: c.faint } : undefined} accessibilityLabel={beta && p.id !== 'free' ? `Normally ${p.price}` : (p.priceNow ?? p.price)}>
                    {!beta && p.prices.yearly ? `${p.prices.yearly.price}/year` : p.price}
                  </Text>
                  <Text variant="caption" tone={beta ? 'brand' : 'faint'} style={{ fontWeight: '600' }}>
                    {beta ? (p.id === 'free' ? 'always free' : 'free in beta') : p.prices.monthly ? `or ${p.prices.monthly.price}/month` : p.priceNote}
                  </Text>
                </View>
                <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? c.ink : c.lineStrong, alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>
                  {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.ink }} /> : null}
                </View>
              </View>
              {on ? (
                <View style={{ gap: space.sm, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
                  {highlights(p.id).map((f) => (
                    <View key={f} style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}>
                      <Ionicons name="checkmark" size={18} color={c.group.removed} style={{ marginTop: 2 }} />
                      <Text variant="callout" style={{ flex: 1 }}>
                        {f}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </Pressable>
          )
        })}
      </View>
      {chosen === 'family' ? <Notice icon="people-outline">Next, you'll name your household and invite the people you live with.</Notice> : null}
      {chosen === 'free' ? (
        <Notice icon="information-circle-outline">
          {beta ? 'During the beta, letters to brokers are included with the free audit. You can change plans on the pricing page (the button below).' : 'The free audit scans and reports. Letters to brokers start when you choose a paid plan on the pricing page (the button below).'}
        </Notice>
      ) : null}
      {error ? <Notice tone="danger" icon="alert-circle-outline">{error}</Notice> : null}
      <Button label="Compare every feature" variant="ghost" size="sm" icon="open-outline" onPress={() => router.push('/pricing')} style={{ alignSelf: 'flex-start' }} />
    </Step>
  )
}

export function LaunchScreen({ ctl, onFinish }: { ctl: OnboardingController; onFinish: () => void }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  useEffect(() => {
    haptics.success()
  }, [])
  const first = firstName(ctl.data.legalName) || 'friend'
  const family = !who.dep && ctl.data.plan === 'family'
  // With billing live and no paid plan (yet), only the free audit runs: say so instead of promising letters.
  const auditOnly = useBilling().status?.removal === false
  return (
    <View style={{ flex: 1 }}>
      <Step center footer={<Cta label={family ? 'Set up my family' : who.dep ? `Open ${who.first}'s dashboard` : 'Open my dashboard'} icon="arrow-forward" onPress={onFinish} />}>
        <View style={{ alignItems: 'center', gap: space.lg }}>
          <Sepia pose="celebrating" size={200} />
          <Reveal delay={200}>
            <Text variant="display" center>
              {who.dep ? `${who.first} is set up.` : `You're all set, ${first}.`}
            </Text>
          </Reveal>
          <Reveal delay={450}>
            <Lead>
              {auditOnly
                ? `Your free audit is reading ${AUDIT_SITES.length} people-search sites. What it finds shows up in your dashboard, with screenshots. Choose a paid plan any time to have Sepia write to the brokers on its list.`
                : who.dep
                  ? `${who.first}'s agent starts sending letters now. You'll see every reply in ${who.first}'s dashboard.`
                  : 'Your agent starts sending letters now. Every reply shows up in your dashboard.'}
            </Lead>
          </Reveal>
          {auditOnly ? null : (
            <Reveal delay={700}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.sm, backgroundColor: c.brandSoft }}>
                <Ionicons name="paper-plane-outline" size={18} color={c.brand} />
                <Text tone="muted">Your agent has started</Text>
              </View>
            </Reveal>
          )}
        </View>
      </Step>
    </View>
  )
}
