import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Text } from '../../components/Text'
import { Quill } from '../../guide/Quill'
import { billing, type Plan } from '../../billing'
import { firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { enablePush } from '../../lib/push'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { Confetti, Cta, Headline, Lead, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { FIRST_BATCH } from './FirstLetters'

function MockNotification({ title, body, delay }: { title: string; body: string; delay: number }) {
  const { c } = useTheme()
  return (
    <Reveal delay={delay}>
      <View style={{ flexDirection: 'row', gap: space.md, padding: space.md, borderRadius: radius.lg, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } }}>
        <View style={{ width: 36, height: 36, borderRadius: 9, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="shield-checkmark" size={20} color={c.accentInk} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text variant="caption" style={{ fontWeight: '700' }}>
              Broker Hub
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
      <Quill pose="waving" size={96} />
      <View style={{ gap: space.md }}>
        <Headline text="I'll tap you on the shoulder — rarely." highlight="rarely" />
        <Lead>
          {web
            ? "In the browser we'll email you when something needs you. Install the phone app for instant alerts."
            : 'Only when a broker confirms a deletion, or when your agent needs a decision only you can make.'}
        </Lead>
      </View>
      <View style={{ gap: space.sm }}>
        <MockNotification delay={200} title="Acxiom deleted your data" body="Confirmed in writing. 1 of 20 done." />
        <MockNotification delay={600} title="Quick question from your agent" body="Spokeo's form wants a phone number. Use yours or skip?" />
      </View>
    </Step>
  )
}

/** Plan screen. Free during beta; `billing` is the seam for RevenueCat (mobile) and Stripe (web). */
export function PlanScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const [plans, setPlans] = useState<Plan[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void billing.offerings().then(setPlans)
  }, [])
  const plan = plans[0]
  const features = ['Letters to every registered broker', 'Replies, forms and deadlines handled', 'Re-requests every 90 days, because data comes back', 'Regulator complaints prepared for you']
  return (
    <Step
      footer={
        <Cta
          label={billing.kind === 'beta' ? "Continue — it's free" : 'Subscribe'}
          loading={busy}
          disabled={!plan}
          onPress={async () => {
            if (!plan) return
            setBusy(true)
            const res = await billing.purchase(plan.id)
            setBusy(false)
            if (res.ok) ctl.next()
          }}
        />
      }
    >
      <View style={{ gap: space.md }}>
        <Headline text="Free while we're in beta." highlight="Free" />
        <Lead>Everything is included. When paid plans arrive, you'll hear first, and nothing already done is undone.</Lead>
      </View>
      <View style={{ borderRadius: radius.xl, borderWidth: 2, borderColor: c.accent, backgroundColor: c.surface, padding: space.xl, gap: space.lg }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View>
            <Text variant="micro" tone="accent" style={{ textTransform: 'uppercase' }}>
              Beta access
            </Text>
            <Text variant="title">{plan?.price ?? 'Free'}</Text>
          </View>
          <View style={{ backgroundColor: c.accentSoft, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill }}>
            <Text variant="caption" tone="accent" style={{ fontWeight: '700' }}>
              Early member
            </Text>
          </View>
        </View>
        <View style={{ gap: space.md }}>
          {features.map((f) => (
            <View key={f} style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
              <Ionicons name="checkmark-circle" size={20} color={c.accent} />
              <Text style={{ flex: 1 }}>{f}</Text>
            </View>
          ))}
        </View>
      </View>
    </Step>
  )
}

export function LaunchScreen({ ctl, onFinish }: { ctl: OnboardingController; onFinish: () => void }) {
  const { c } = useTheme()
  const [party, setParty] = useState(false)
  useEffect(() => {
    haptics.success()
    const t = setTimeout(() => setParty(true), 250)
    return () => clearTimeout(t)
  }, [])
  const first = firstName(ctl.data.legalName) || 'friend'
  return (
    <View style={{ flex: 1 }}>
      <Step center footer={<Cta label="Open my dashboard" icon="arrow-forward" onPress={onFinish} />}>
        <View style={{ alignItems: 'center', gap: space.lg }}>
          <Quill pose="celebrating" size={200} />
          <Reveal delay={200}>
            <Text variant="display" center>
              You're all set, {first}!
            </Text>
          </Reveal>
          <Reveal delay={450}>
            <Lead>Your agent is sending its first letters now. I'll let you know when brokers answer.</Lead>
          </Reveal>
          <Reveal delay={700}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: c.accentSoft }}>
              <Ionicons name="paper-plane" size={18} color={c.accent} />
              <Text variant="headline" tone="accent">
                {FIRST_BATCH}
              </Text>
              <Text tone="muted">letters on their way</Text>
            </View>
          </Reveal>
        </View>
      </Step>
      <Confetti active={party} />
    </View>
  )
}
