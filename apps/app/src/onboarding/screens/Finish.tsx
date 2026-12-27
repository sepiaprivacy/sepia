import { useEffect, useState } from 'react'
import { Image, Platform, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { ADDED_PRICE, AI_LIMIT_LINE, FEATURES, noExtras, PLANS, SOME_SITES, TESTING } from '@sepia/brand'
import { MAX_PEOPLE } from '@sepia/core'
import { useFirstLetters } from '../../api'
import { Text } from '../../components/Text'
import { ArrowLink, Button, Notice } from '../../components/ui'
import { CodeField } from '../../billing/CodeField'
import { nameOf, renewsAt, settleNote, toSettle, WEB_CLOSED } from '../../billing/offer'
import type { Outcome } from '../../billing/purchase'
import { PeoplePicker } from '../../billing/PeoplePicker'
import { rules } from '../../billing/rules'
import { SaleTerms } from '../../billing/SaleTerms'
import { sourceHere, SOURCE_NAME, useBilling } from '../../billing/useBilling'
import { config } from '../../lib/config'
import { firstName } from '../../lib/format'
import { codePlanLine, forWhom, NOT_FOR_SALE } from '../../lib/words'
import { haptics } from '../../lib/haptics'
import { enablePush, pushAvailable } from '../../lib/push'
import { useLayout, useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { ChoiceMark, Cta, Fact, Facts, Guide, Headline, Lead, Reveal, SecondaryCta, Step } from '../components'
import { DiscreetChoice, PaceChoices } from '../../updates/Choices'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const APP_ICON = require('../../../assets/icon.png')

function MockNotification({ title, body, delay }: { title: string; body: string; delay: number }) {
  const { c } = useTheme()
  return (
    <Reveal delay={delay}>
      <View style={{ flexDirection: 'row', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
        <Image source={APP_ICON} style={{ width: 36, height: 36, borderRadius: radius.md }} accessible={false} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text variant="caption" style={{ fontWeight: '500' }}>
              Sepia Privacy
            </Text>
            <Text variant="caption" tone="faint">
              now
            </Text>
          </View>
          <Text variant="callout" style={{ fontWeight: '500' }}>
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
  // On the web, and in an app that cannot get alerts, email is all there is.
  const emailOnly = !pushAvailable()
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
        emailOnly ? (
          <Cta label="Continue" onPress={ctl.next} />
        ) : (
          <>
            <Cta label={done === 'granted' ? 'Notifications are on' : 'Turn on notifications'} loading={busy} onPress={() => void enable()} />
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
      <Guide pose="envelope" />
      <View style={{ gap: space.md }}>
        <Headline text="How you hear from me." />
        <Lead>
          {selfMode
            ? 'You run Sepia yourself, so it does not email you. Open the dashboard to see what needs you.'
            : emailOnly
              ? 'I email you what was done, what came of it and what needs you. Choose how often. You can change it in Settings at any time.'
              : 'I email you what was done, what came of it and what needs you. This phone can also show a short alert. You can change both in Settings at any time.'}
        </Lead>
      </View>
      {emailOnly ? null : (
        <View style={{ gap: space.sm }}>
          <MockNotification delay={200} title="Sepia Privacy" body="Something in your account needs you." />
          <Text variant="callout" tone="muted">
            That is all an alert ever says. Names, brokers and listings stay inside the app.
          </Text>
        </View>
      )}
      {selfMode ? null : <PaceChoices setup />}
      {selfMode ? null : <DiscreetChoice last />}
      {failed ? (
        <Notice tone="warn">
          Notifications are allowed, but this phone could not be registered. Try again, or carry on: email still reaches you.
        </Notice>
      ) : null}
    </Step>
  )
}

const FREE = PLANS.find((p) => p.id === 'free')!
const PLAN = PLANS.find((p) => p.id === 'sepia')!

/** What each of the two adds, from the shared feature table. */
function highlights(id: 'free' | 'sepia', beta: boolean): string[] {
  // During the beta the free audit includes removal too, so it does not say that nothing is sent.
  if (id === 'free') return ['Search of the people-search sites Sepia can search with plain code', 'A screenshot of up to 3 listings per site', ...(beta ? [] : ['No letters or opt-outs are sent'])]
  return FEATURES.filter((f) => f.group === 'Remove it' && f.plans.sepia === true && f.plans.free === false)
    .slice(0, 3)
    .map((f) => f.label)
}

/**
 * The free audit or the plan, from @sepia/brand, and for the plan how many people it covers, with the total for a year
 * before anything is bought. During the beta everything is free; with billing live the plan is bought here through the
 * store (`billing`: RevenueCat on every platform), at the store's price. A plan for more than one person leads into
 * adding the others after onboarding.
 */
export function PlanScreen({ ctl, onAuditOnly }: { ctl: OnboardingController; onAuditOnly: () => void }) {
  const { c } = useTheme()
  const { large, scale } = useLayout()
  const { prices, sizes, status, live, closed, byCode, shut, unreachable, loading, retry, buy, restore } = useBilling({ store: true })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Pick<Outcome, 'tone' | 'text'> | null>(null)
  const [restoring, setRestoring] = useState(false)
  // A code in the field: using it is the main thing on the screen, and going on without it the other one.
  const [codeTyped, setCodeTyped] = useState(false)
  // What the server enforces decides the wording, not whether this build happens to have a store key.
  const beta = status?.mode !== 'live'
  const people = prices.find((r) => r.people === ctl.data.people)?.people ?? prices[0]?.people ?? 1
  const sold = live ? sizes.find((x) => x.people === people) : undefined
  /** The server enforces plans, and there is no store here to buy one from, or it has no price for it. */
  /** A subscription from before that can still be charged: nothing is sold beside it. */
  const open = !beta && status ? toSettle(status, sourceHere()) : null
  const cannotBuy = !beta && (!sold || closed || !!open)
  const chosen = cannotBuy ? 'free' : (ctl.data.plan ?? 'sepia')
  /** The plan can be chosen only where it can be had: in the beta, or where the store has a price for it. */
  const offered = [FREE, ...(cannotBuy ? [] : [PLAN])]
  const plan = offered.find((p) => p.id === chosen)
  // A plan is on already: a code used at sign-up or right here, or a plan bought before. Nothing is left to choose.
  if (status && !beta && status.plan !== 'free') {
    const name = nameOf(status.people)
    return (
      <Step
        footer={
          <Cta
            label="Set up removal"
            onPress={() => {
              ctl.update({ plan: 'sepia', people: status.people })
              ctl.next()
            }}
          />
        }
      >
        <Guide pose="proud" />
        <View style={{ gap: space.md }}>
          <Headline text={`${name} is on.`} />
          <Lead>{status.source === 'code' ? codePlanLine(status, rules.codes) : 'Removal is part of your plan.'}</Lead>
        </View>
        <Text variant="callout" tone="muted">
          Next you choose what the letters say and sign that Sepia may send them. Nothing goes out until you approve it.
        </Text>
      </Step>
    )
  }
  const about =
    chosen !== 'free'
      ? people > 1
        ? 'After your own setup you add the others: adults join with their own login, and you manage children and adults you care for.'
        : null
      : beta
        ? 'During the beta every plan includes removal, this one too. You can change plans in Settings.'
        : byCode || shut
          ? null
          : 'The free audit searches and reports. The search types your name and place into those sites. No letter and no opt-out request is sent. You can start removal later from Settings or your dashboard.'
  return (
    <Step
      footer={
        <>
          {/* Beside the button and never a scroll away: what is charged, and that it renews. */}
          {!beta && plan?.id === 'sepia' && sold ? (
            <Text variant="caption" tone="muted" center>
              {renewsAt(sold.price, Platform.OS)} {AI_LIMIT_LINE}
            </Text>
          ) : null}
          <Cta
            label={!plan ? 'Continue' : chosen === 'free' && !beta ? 'Keep the free audit' : beta ? `Continue with ${plan.name}` : `Choose ${nameOf(people)}`}
            variant={byCode && codeTyped ? 'ghost' : 'primary'}
            loading={busy}
            disabled={!plan}
            onPress={async () => {
              if (!plan) return
              setBusy(true)
              setNote(null)
              try {
                // With plans enforced, the free audit sends nothing: there is nothing more to set up.
                if (plan.id === 'free' && !beta) {
                  ctl.update({ plan: 'free' })
                  return onAuditOnly()
                }
                // In the beta nothing is bought. A plan that is not on yet (waiting for an approval) stays on this page.
                const out = beta || plan.id === 'free' ? { on: true as const } : await buy(people)
                if (out?.on) {
                  ctl.update({ plan: plan.id === 'free' ? 'free' : 'sepia', people })
                  ctl.next()
                } else setNote(out)
              } catch (e) {
                setNote({ tone: 'danger', text: e instanceof Error ? e.message : 'The purchase did not go through.' })
              } finally {
                setBusy(false)
              }
            }}
          />
        </>
      }
    >
      <View style={{ gap: space.md }}>
        <Headline text={byCode || shut ? 'Removal needs a plan.' : 'One plan, for as many as you add.'} />
        <Lead>{beta ? `Everything is free while we're in beta, for up to ${MAX_PEOPLE} people. When paid plans start, we'll ask first, and nothing already done is undone.` : byCode ? `${NOT_FOR_SALE} The audit stays free.` : shut ? 'Plans are not in this app yet. The audit stays free.' : `Removal needs a plan. The audit stays free. ${noExtras(Platform.OS === 'web' ? TESTING : SOME_SITES)}`}</Lead>
      </View>
      {byCode ? (
        <CodeField onTyped={setCodeTyped} />
      ) : unreachable ? (
        <Notice tone="warn" action={<Button label="Try again" size="sm" variant="secondary" onPress={retry} style={{ alignSelf: 'flex-start' }} />}>
          The prices could not be read from {SOURCE_NAME[sourceHere()]}. You can keep the free audit, and choose a plan later from Settings.
        </Notice>
      ) : open ? (
        <Notice tone="warn" action={<Button label="Open Your plan" size="sm" variant="secondary" onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />}>
          {settleNote(open, sourceHere())}
        </Notice>
      ) : cannotBuy && !shut && !loading ? (
        <Notice tone="warn">
          {closed ? `${WEB_CLOSED} You can choose a plan later from Settings.` : 'Plans cannot be bought on this device yet. You can keep the free audit, and choose a plan later from Settings on a device that can.'}
        </Notice>
      ) : null}
      {byCode ? (
        <PlansAhead />
      ) : shut ? null : (
        <View role="radiogroup" accessibilityLabel="Plans" style={{ borderWidth: 1, borderColor: c.lineStrong, borderRadius: radius.lg, overflow: 'hidden' }}>
          {offered.map((p, i) => {
            const on = p.id === chosen
            const price = p.id === 'free' ? p.price : prices[0] ? `${prices[0].total}/year` : ''
            const was = beta && p.id !== 'free'
            return (
              <Pressable
                key={p.id}
                role="radio"
                aria-checked={on}
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${p.name}, ${price ? `${price}, ` : ''}${was ? 'free during the beta' : ''}. ${p.tagline}`}
                onPress={() => {
                  haptics.select()
                  ctl.update({ plan: p.id === 'free' ? 'free' : 'sepia' })
                }}
                style={{
                  borderTopWidth: i ? 1 : 0,
                  borderTopColor: c.line,
                  backgroundColor: on ? c.sunken : 'transparent',
                  padding: space.lg + space.xs,
                  gap: space.sm,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: large ? 'flex-start' : 'center', gap: space.md }}>
                  {/* Beside the first line of the name, however tall that line is. */}
                  <View style={large ? { height: 24 * scale, justifyContent: 'center' } : undefined}>
                    <ChoiceMark on={on} />
                  </View>
                  <View style={large ? { flex: 1 } : { display: 'contents' }}>
                  <Text variant="headline" role={undefined} style={large ? undefined : { flex: 1 }}>
                    {p.name}
                  </Text>
                  <Text variant="headline" role={undefined} tone={was ? 'faint' : 'ink'} style={was ? { textDecorationLine: 'line-through', fontWeight: '400' } : undefined} accessibilityLabel={was && price ? `Normally ${price}` : price}>
                    {price}
                  </Text>
                  </View>
                </View>
                <View style={{ paddingLeft: large ? 0 : 20 + space.md, gap: space.sm }}>
                  <Text variant="micro" tone="muted">
                    {beta && p.id !== 'free' ? 'Free in beta · ' : ''}
                    {p.id === 'free' ? forWhom(p) : `For the first person. Up to ${MAX_PEOPLE} in all`}
                  </Text>
                  <Text variant="callout" tone={on ? 'ink' : 'muted'}>
                    {p.tagline}
                  </Text>
                  {on ? (
                    <View style={{ gap: space.xs, paddingTop: space.xs }}>
                      {highlights(p.id === 'free' ? 'free' : 'sepia', beta).map((f) => (
                        <View key={f} style={{ flexDirection: 'row', gap: 9 }}>
                          <View style={{ width: 7, height: 1, marginTop: 11, backgroundColor: c.muted }} />
                          <Text variant="callout" tone="muted" style={{ flex: 1 }}>
                            {f}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
      {/* Below the choice and not in it: buttons inside a radio button cannot be reached by a screen reader. */}
      {!byCode && !shut && chosen === 'sepia' && prices.length > 1 ? (
        <View style={{ gap: space.md }}>
          <Text variant="headline">How many people?</Text>
          <PeoplePicker rows={prices} people={people} onChange={(n) => ctl.update({ people: n })} disabled={busy} />
        </View>
      ) : null}
      {about ? (
        <Text variant="callout" tone="muted">
          {about}
        </Text>
      ) : null}
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {live && !cannotBuy ? (
        <>
          <SaleTerms />
          <Button
            label="Restore purchases"
            size="sm"
            variant="secondary"
            disabled={busy}
            loading={restoring}
            onPress={() => {
              setRestoring(true)
              setNote(null)
              restore()
                .then(setNote)
                .catch((e: unknown) => setNote({ tone: 'danger', text: e instanceof Error ? e.message : 'Nothing was restored.' }))
                .finally(() => setRestoring(false))
            }}
            style={{ alignSelf: 'flex-start' }}
          />
        </>
      ) : null}
      {shut ? null : <ArrowLink label="Everything in the plan" onPress={() => router.push('/pricing')} />}
    </Step>
  )
}

/** What the plan does and what it will cost, as facts: nothing here can be picked, because nothing is for sale. */
function PlansAhead() {
  return (
    <Facts>
      <Fact k={PLAN.name}>
        <Text variant="callout">{PLAN.tagline}</Text>
        <Text variant="callout" tone="muted">
          {rules.publishedPrices ? `${PLAN.price.replace('/year', ' per year')} for one person. ${ADDED_PRICE.replace('/year', ' per year')} for each person you add, up to ${MAX_PEOPLE} in total.` : `For ${PLAN.people}.`}
        </Text>
      </Fact>
    </Facts>
  )
}

export function LaunchScreen({ ctl, onFinish }: { ctl: OnboardingController; onFinish: () => void }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  useEffect(() => {
    haptics.success()
  }, [])
  const first = firstName(ctl.data.legalName) || 'friend'
  const others = !who.dep && ctl.data.plan === 'sepia' && (ctl.data.people ?? 1) > 1
  // With billing live and no plan (yet), only the free audit runs: say so instead of promising letters.
  const auditOnly = useBilling().status?.removal === false
  // What the server will really send on day one (the letters still queued, capped at the daily number).
  const letters = useFirstLetters(!auditOnly)
  const held = letters.data?.held === true
  const sending = letters.data && !held ? Math.min(letters.data.perDay, letters.data.first.length || letters.data.perDay) : 0
  return (
    <Step footer={<Cta label={others ? 'Add the others' : who.dep ? `Open ${who.first}'s dashboard` : 'Open my dashboard'} onPress={onFinish} />}>
      <Guide pose="celebrating" />
      <View style={{ gap: space.md }}>
        <Headline size="display" text={who.dep ? `${who.first} is set up.` : `You're all set, ${first}.`} />
        <Lead>
          {auditOnly
            ? 'Your free audit is on your dashboard, with a screenshot of up to 3 listings per site. With a plan, Sepia asks the sites and the brokers to remove you.'
            : held || !letters.data
              ? `Everything is approved. ${who.dep ? `${who.first}'s` : 'Your'} dashboard shows when the letters go out, and every reply.`
              : who.dep
                ? `${who.first}'s agent is sending the first letters now. You'll see every reply in ${who.first}'s dashboard.`
                : 'Your agent is sending its first letters now. Every letter and every reply will be on your dashboard.'}
        </Lead>
      </View>
      {auditOnly || !sending ? null : (
        <Reveal delay={300}>
          <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.lg, gap: space.xs }}>
            <Text variant="micro" tone="muted">
              {sending === 1 ? 'Letter going out today' : 'Letters going out today'}
            </Text>
            <Text variant="number" mono style={{ fontSize: 44, lineHeight: 50, letterSpacing: -1.8, fontWeight: '400' }}>
              {sending}
            </Text>
          </View>
        </Reveal>
      )}
    </Step>
  )
}
