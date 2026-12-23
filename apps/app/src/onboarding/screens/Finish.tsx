import { useEffect, useState } from 'react'
import { Image, Platform, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { FEATURES } from '@sepia/brand'
import { useFirstLetters } from '../../api'
import { Text } from '../../components/Text'
import { Button, Notice } from '../../components/ui'
import { Sepia } from '../../guide/Sepia'
import { billing, type BillablePlanId } from '../../billing'
import { useBilling } from '../../billing/useBilling'
import { config } from '../../lib/config'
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

/**
 * How a person hears from Sepia. Email is on by default and works everywhere; a phone can also be told. What the
 * samples show is the real, fixed push text: it never carries a name, a broker or a listing.
 */
export function NotificationsScreen({ ctl }: { ctl: OnboardingController }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const web = Platform.OS === 'web'
  const done = ctl.data.notifications
  const enable = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const result = await enablePush()
      if (result === 'failed') return setFailed(true)
      ctl.update({ notifications: result === 'granted' ? 'granted' : 'denied' })
      if (result === 'granted') haptics.success()
      ctl.next()
    } finally {
      setBusy(false)
    }
  }
  const selfMode = config.mode === 'self'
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
        <Headline text="How you hear from me." highlight="hear from me" />
        <Lead>
          {selfMode
            ? 'You run Sepia yourself, so it does not email you. Open the dashboard to see what needs you.'
            : web
              ? 'I email you when something needs you, when the first broker confirms a deletion, and once a week if anything changed. You can turn that off in Settings.'
              : 'I email you when something needs you and once a week if anything changed. This phone can also show a short alert. You can turn either off in Settings.'}
        </Lead>
      </View>
      {web ? null : (
        <View style={{ gap: space.sm }}>
          <MockNotification delay={200} title="Sepia" body="Something in your account needs you." />
          <Text variant="caption" tone="faint">
            That is all an alert ever says. Names, brokers and listings stay inside the app.
          </Text>
        </View>
      )}
      {failed ? (
        <Notice tone="warn" icon="alert-circle-outline">
          Notifications are allowed, but this phone could not be registered. Try again, or carry on: email still reaches you.
        </Notice>
      ) : null}
    </Step>
  )
}

/** What each plan adds, from the shared feature table. */
function highlights(id: BillablePlanId): string[] {
  if (id === 'free') return ['Search of the people-search sites Sepia can search with plain code', 'A screenshot of up to 3 listings per site', 'No letters or opt-outs are sent']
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
export function PlanScreen({ ctl, onAuditOnly }: { ctl: OnboardingController; onAuditOnly: () => void }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const { plans, status, live, sync } = useBilling()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // What the server enforces decides the wording, not whether this build happens to have a store key.
  const beta = status?.mode !== 'live'
  /** The server enforces plans, but this device has no store to buy one from. */
  const cannotBuy = !beta && !live
  const chosen = cannotBuy ? 'free' : (ctl.data.plan ?? 'sepia')
  const plan = plans.find((p) => p.id === chosen)
  return (
    <Step
      footer={
        <Cta
          label={!plan ? 'Continue' : chosen === 'free' && !beta ? 'Keep the free audit' : chosen === 'family' ? `Continue with ${plan.name}` : beta ? `Continue with ${plan.name}: free` : `Choose ${plan.name}`}
          loading={busy}
          disabled={!plan}
          onPress={async () => {
            if (!plan) return
            setBusy(true)
            setError(null)
            try {
              // With plans enforced, the free audit sends nothing: there is nothing more to set up.
              if (plan.id === 'free' && !beta) {
                ctl.update({ plan: 'free' })
                return onAuditOnly()
              }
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
        <Lead>{beta ? "Every plan is free while we're in beta. When paid plans start, we'll ask first, and nothing already done is undone." : 'Removal needs a paid plan. The audit stays free. You can change or cancel a plan at any time in Settings.'}</Lead>
      </View>
      {cannotBuy ? (
        <Notice tone="warn" icon="alert-circle-outline">
          Paid plans cannot be bought on this device yet. You can keep the free audit, and choose a plan later from Settings on a device that can.
        </Notice>
      ) : null}
      <View style={{ gap: space.md }} role="radiogroup" accessibilityLabel="Plans">
        {plans.filter((p) => !cannotBuy || p.id === 'free').map((p) => {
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
                          Removal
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
          {beta ? 'During the beta every plan includes removal, this one too. You can change plans in Settings.' : 'The free audit searches and reports. Nothing is sent to anyone. You can start removal later from Settings or your dashboard.'}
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
  // What the server will really send on day one (the letters still queued, capped at the daily number).
  const letters = useFirstLetters(!auditOnly)
  const sending = letters.data ? Math.min(letters.data.perDay, letters.data.first.length || letters.data.perDay) : 0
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
                ? 'Your free audit is on your dashboard, with a screenshot of up to 3 listings per site. Choose a plan in Settings when you want them removed.'
                : who.dep
                  ? `${who.first}'s agent is sending the first letters now. You'll see every reply in ${who.first}'s dashboard.`
                  : 'Your agent is sending its first letters now. Every letter and every reply will be on your dashboard.'}
            </Lead>
          </Reveal>
          {auditOnly || !sending ? null : (
            <Reveal delay={700}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.sm, backgroundColor: c.brandSoft }}>
                <Ionicons name="paper-plane-outline" size={18} color={c.brand} />
                <Text variant="headline" tone="brand">
                  {sending}
                </Text>
                <Text tone="muted">{sending === 1 ? 'letter goes out today' : 'letters go out today'}</Text>
              </View>
            </Reveal>
          )}
        </View>
      </Step>
    </View>
  )
}
