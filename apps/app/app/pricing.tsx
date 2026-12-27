import { keyboardScroll } from '../src/components/KeyboardSafe'
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Linking, Platform, Pressable, ScrollView, StyleSheet, View, type TextInput } from 'react-native'
import { Redirect, router, Stack } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AI_LIMIT_LINE, comparison, FEATURES, LIMITS, noExtras, PLANS, SOME_SITES, SOME_SITES_NOTE, TESTING, type Cell, type Feature, type PlanInfo } from '@sepia/brand'
import type { BillingStatus } from '@sepia/contracts'
import { CodeField } from '../src/billing/CodeField'
import { buys, changeNote, coveredByOthers, leftoverNote, manages, nameOf, paidPeople, planStep, renewalUnpaid, settleNote, stepLabel, toSettle, WEB_CLOSED, type PlanStep } from '../src/billing/offer'
import { PeoplePicker } from '../src/billing/PeoplePicker'
import { rules } from '../src/billing/rules'
import { SaleTerms } from '../src/billing/SaleTerms'
import { sourceHere, sourceAt, SOURCE_NAME, useBilling } from '../src/billing/useBilling'
import { LogoLockup } from '../src/components/Logo'
import { BackBar } from '../src/components/Nav'
import { usePageEdge } from '../src/components/Screen'
import { COVERAGE_LABEL } from '../src/data/brokerFacts'
import { AUDIT_SITES } from '../src/data/fieldSites'
import { Actions, ArrowLink, Badge, Button, Dash, Notice, Section } from '../src/components/ui'
import { Text } from '../src/components/Text'
import { codeCta, codePlanLine, forWhom, NOT_FOR_SALE, NOT_IN_THIS_APP } from '../src/lib/words'
import { REPO_URL } from '../src/lib/links'
import { useProfile } from '../src/profile/ProfileProvider'
import { light, maxContentWidth, night, radius, space } from '../src/theme/tokens'
import { PaletteOverride, useLayout, useTheme } from '../src/theme/ThemeProvider'
import { config } from '../src/lib/config'
import { usePlansStand, useWaitlistClosed } from '../src/waitlist'

const web = Platform.OS === 'web'
const ABOUT_APPS = /iPhone (or|and) Android/
/** The phone apps show what they and a plan bought in them give: not running it yourself, not the web app, nothing not built yet. */
const COLUMNS = web ? PLANS : PLANS.filter((p) => p.id !== 'self')
const inThisApp = (f: Feature) => web || !(f.soon || ABOUT_APPS.test(f.label) || f.label === 'Web app')
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/**
 * Public pricing page: the free audit and the plan, how many people it covers and what that costs a year, everything it
 * includes, and what Sepia cannot do yet. Also the web landing's
 * /pricing. The comparison with other services shows only once their figures were checked first-hand (@sepia/brand).
 * Signed in with billing live, it is also where you buy, change, restore and manage your plan, with the store's real
 * yearly prices (useBilling). Otherwise the prices are the published ones from @sepia/brand. The plan is sold by the
 * year only.
 *
 * In the phone apps it only compares: a plan is chosen under Your plan, where the store's terms stand beside the button,
 * and a price is the store's own or not there (src/billing/rules.ts).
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
  const edge = usePageEdge()
  // What is said about the phone apps is for people who do not have one yet.
  const features = FEATURES.filter(inThisApp)
  const groups = [...new Set(features.map((f) => f.group))]
  const b = useBilling({ store: true })
  const { household, meMember } = useProfile()
  const closed = useWaitlistClosed()
  const stand = usePlansStand()
  /** Prices are shown, and nothing can be bought: the account's own answer once signed in, the service's before. */
  const byCode = b.signedIn ? b.byCode : closed === false && stand === 'code'
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ tone: 'brand' | 'warn' | 'danger'; text: string } | null>(null)
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const codeField = useRef<ComponentRef<typeof TextInput>>(null)
  const codeAt = useRef(0)
  const covers = b.status?.people ?? 0
  const [picked, pick] = useState<number | null>(null)
  // What was bought is where the picker starts next time.
  useEffect(() => pick(null), [covers])
  const mine = b.status ? paidPeople(b.status) : 0
  const people = b.prices.find((r) => r.people === (picked ?? (covers || 1)))?.people ?? b.prices[0]?.people ?? 1
  const setUp = household && meMember?.role === 'owner' ? household.members.filter((m) => m.status === 'active').length : 1
  const rivals = web ? comparison(COVERAGE_LABEL) : []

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

  const buy = () => run('sepia', async () => setNote(await b.buy(people)))
  const restore = () => run('restore', async () => setNote(await b.restore()))

  const open = b.live && b.signedIn && b.status ? (mine ? null : toSettle(b.status, sourceHere())) : null
  const leftover = b.live && b.status && mine ? leftoverNote(b.status) : null

  const choose = (p: PlanInfo) => {
    if (p.id === 'self') return void Linking.openURL(REPO_URL)
    if (b.live && b.signedIn && p.id !== 'free') return void (step && manages(step) ? run('sepia', b.manage) : buy())
    // Your plan says why the web sells nothing now, and holds what can still be done about a plan.
    if (b.closed && b.signedIn && p.id !== 'free' && step !== 'portal') return void router.push('/plan')
    // Nothing is for sale: the plan's button leads to where a code is entered, further down this page once signed in.
    if (byCode && p.id !== 'free' && b.signedIn) {
      if (!codeField.current) return void router.push('/plan')
      scroll.current?.scrollTo({ y: codeAt.current, animated: true })
      // On the web the browser would jump to a focused field; the scroll above goes there instead.
      return void (codeField.current as { focus(o?: { preventScroll: boolean }): void }).focus({ preventScroll: true })
    }
    if (byCode && p.id !== 'free') return void router.push({ pathname: '/register', params: { intent: people > 1 ? 'people' : 'protect', people: String(people), code: '' } })
    // Signed-in visitors are bounced from /register to the gate, which resumes wherever they are.
    router.push({ pathname: '/register', params: p.id === 'free' ? { intent: 'audit' } : { intent: people > 1 ? 'people' : 'protect', people: String(people) } })
  }

  const step = b.live && b.signedIn && b.status ? planStep(people, b.status, { here: sourceHere(), sellable: b.sizes.some((x) => x.people === people) }) : null
  const card = (p: PlanInfo) => {
    const paid = p.id === 'sepia'
    const plain = ctaFor(p, (b.live || b.byCode) && b.signedIn ? b.status : null, step, people, mine, byCode)
    // While sign-ups are closed these open the waitlist, so they say so.
    const cta = closed && !b.signedIn && p.id !== 'self' ? { ...plain, label: 'Join the waitlist' } : plain
    const row = b.prices.find((r) => r.people === people)
    return { price: paid ? (row?.total ?? null) : p.price, who: paid && row ? (people === 1 ? 'For one person' : `For ${people} people`) : forWhom(p), yearly: paid, cta: web ? cta : null, mine: (b.live || b.byCode) && b.signedIn && (paid ? covers > 0 && covers === people : covers === 0) }
  }
  const self = PLANS.find((p) => p.id === 'self')!

  return (
    <>
      <Stack.Screen options={{ headerShown: b.signedIn, header: () => <BackBar /> }} />
      <ScrollView ref={scroll} {...keyboardScroll} style={{ backgroundColor: c.bg, marginTop: b.signedIn ? 0 : insets.top }} contentContainerStyle={{ paddingTop: b.signedIn ? space.lg : space.xl, paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxxl : space.lg }}>
        <View style={{ width: '100%', maxWidth: maxContentWidth, gap: wide ? space.xxxl : space.xxl, ...edge }}>
          <View style={{ gap: space.lg }}>
            {b.signedIn ? null : <LogoLockup height={28} />}
            <Text variant="display" style={{ maxWidth: 620, marginTop: b.signedIn ? 0 : space.xl }}>
              Search {AUDIT_SITES.length} people-search sites, free. Then Sepia writes to the brokers.
            </Text>
            <Text tone="muted" style={{ maxWidth: 620 }}>
              The free audit searches {AUDIT_SITES.length} people-search sites and shows what it finds, with screenshots. A site that turns the search away, asks for a human check or cannot be read is shown as such. Sepia Privacy then writes to every broker on its list that takes email, reads the replies and follows up on each request.
            </Text>
          </View>

          {b.signedIn && b.status?.mode === 'beta' ? <Notice>Every plan is free while we're in beta, letters to brokers included. When paid plans start, we'll ask first, and nothing already done is undone.</Notice> : null}
          {web && (b.live || b.byCode) && b.signedIn && b.status ? <YourPlan store={b.live} status={b.status} busy={busy} onManage={() => void run('manage', b.manage)} onRestore={() => void restore()} /> : null}
          {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
          {leftover ? <Notice tone="warn">{leftover}</Notice> : null}

          <View style={{ gap: space.md }}>
            {/* The site's plan panel: the free audit on ink, the plan printed on paper with the people it covers, and
                self-hosting as one row underneath, since it is a different kind of choice. */}
            <PaletteOverride palette={night}>
              <View style={{ backgroundColor: night.bg, borderWidth: 1, borderColor: c.scheme === 'dark' ? night.lineStrong : night.bg, borderRadius: radius.lg, overflow: 'hidden' }}>
                <View style={{ flexDirection: wide ? 'row' : 'column' }}>
                  {PLANS.filter((p) => p.id !== 'self').map((p, i) => (
                    <PaletteOverride key={p.id} palette={p.highlight ? light : night}>
                      <Tier p={p} {...card(p)} first={i === 0} wide={wide} busy={busy === p.id} onPress={() => choose(p)}>
                        {p.id === 'sepia' ? (
                          <>
                            {b.prices.length > 1 ? <PeoplePicker rows={b.prices} people={people} onChange={pick} disabled={!!busy} now={mine} /> : null}
                            {open ? <Text variant="caption">{settleNote(open, sourceHere())}</Text> : null}
                            {step && b.status && changeNote(step, people, b.status, Platform.OS, setUp) ? (
                              <Text variant="caption" tone="muted">
                                {changeNote(step, people, b.status, Platform.OS, setUp)}
                              </Text>
                            ) : null}
                            <Text variant="caption" tone="muted">
                              {noExtras(web ? TESTING : SOME_SITES)} {AI_LIMIT_LINE}
                            </Text>
                          </>
                        ) : null}
                      </Tier>
                    </PaletteOverride>
                  ))}
                </View>
                {web ? <Pressable
                  role="link"
                  accessibilityLabel={`${self.name}: ${self.price}, ${self.priceNote}. ${self.tagline} ${self.cta} on GitHub`}
                  onPress={() => choose(self)}
                  style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.xl, paddingVertical: space.lg, paddingHorizontal: space.xl, borderTopWidth: 1, borderTopColor: night.line, backgroundColor: pressed || hovered ? night.surface : 'transparent' })}
                >
                  <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'flex-start', columnGap: space.xl, rowGap: space.xs }}>
                    <Text variant="bodyStrong">{self.name}</Text>
                    <Text variant="micro" tone="muted">
                      {self.price}, {self.priceNote}
                    </Text>
                    <Text variant="callout" tone="muted" style={{ flexShrink: 1 }}>
                      {self.tagline}
                    </Text>
                  </View>
                  <Text variant="micro">{self.cta} →</Text>
                </Pressable> : null}
              </View>
            </PaletteOverride>
            {byCode ? <Text style={{ maxWidth: 680 }}>{NOT_FOR_SALE}</Text> : null}
            {b.closed ? <Text style={{ maxWidth: 680 }}>{WEB_CLOSED}</Text> : null}
            {!web && b.shut ? <Text style={{ maxWidth: 680 }}>{NOT_IN_THIS_APP}</Text> : null}
            {!web && b.signedIn && !b.shut && b.status?.mode === 'live' ? <ArrowLink label={byCode ? 'Use a code' : 'Choose a plan'} onPress={() => router.push('/plan')} /> : null}
            {web && b.live && b.signedIn ? (
              <View style={{ maxWidth: 680 }}>
                <SaleTerms />
              </View>
            ) : null}
          </View>

          {web && b.signedIn && b.status?.mode === 'live' && !(covers > 0 && b.status.source !== 'code') && !coveredByOthers(b.status) ? (
            <View onLayout={(e) => (codeAt.current = e.nativeEvent.layout.y)}>
            <Section title="Use a code">
              <CodeField ref={codeField} onUsed={(s) => setNote({ tone: 'brand', text: `${nameOf(s.people)} is on. ${codePlanLine(s)}` })} />
            </Section>
            </View>
          ) : null}

          <View style={{ gap: space.lg }}>
            <View style={{ gap: space.xs }}>
              <Text variant="title">What the plan includes</Text>
              <Text variant="caption" tone="muted">
                {web ? `“${TESTING.replace(/^./, (x) => x.toUpperCase())}” means built, but not yet proven on real sites. “Soon” means not built yet.` : `“${SOME_SITES.replace(/^./, (x) => x.toUpperCase())}”: ${SOME_SITES_NOTE.replace(/^./, (x) => x.toLowerCase())}`}
              </Text>
            </View>
            {/* On a phone the columns sit under each feature, so all of them are on screen. A table that scrolls
                sideways showed only the free column, and read as if Sepia did nothing. */}
            {wide ? <PlanNames /> : null}
            {groups.map((g, i) => (
              <View key={g} style={{ marginTop: wide && i === 0 ? -space.lg : space.sm }}>
                <View style={{ paddingTop: wide ? space.xl : 0, paddingBottom: space.sm }}>
                  <Text variant="headline">{g}</Text>
                </View>
                {wide ? null : <PlanNames />}
                {features.filter((f) => f.group === g).map((f) => (
                  <FeatureRow key={f.label} f={f} wide={wide} />
                ))}
              </View>
            ))}
          </View>

          <Section title="What Sepia can’t do yet">
            <View style={{ gap: 10 }} role="list">
              {LIMITS.map((l) => (web || !ABOUT_APPS.test(l) ? <Dash key={l}>{l}</Dash> : null))}
            </View>
          </Section>

          {rivals.length > 0 ? (
            <View style={{ gap: space.md }}>
              <Text variant="title">How Sepia Privacy compares</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
                <View style={{ minWidth: 860, flex: 1 }}>
                  <CompareRow header cells={['Service', 'Price per person / year', 'Coverage', 'More people', 'Rescans', 'Open source']} />
                  {rivals.map((x, i) => (
                    <CompareRow key={x.name} strong={i === 0} cells={[x.name, x.price, x.coverage, x.family, x.rescans, x.openSource ? 'Yes' : 'No']} />
                  ))}
                </View>
              </ScrollView>
              <Text variant="caption" tone="muted">
                Read on each provider's own page: {rivals.filter((x) => x.source).map((x) => `${x.name} on ${x.checkedAt}`).join(', ')}. Plans change, so check their site.
              </Text>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </>
  )
}

/** One tier of the panel. */
function Tier({ p, price, who, yearly, cta, mine, first, wide, busy, onPress, children }: { p: PlanInfo; /** null: no price may be shown here. */ price: string | null; who: string; yearly: boolean; /** null: nothing is chosen on this page. */ cta: { label: string; disabled: boolean } | null; mine: boolean; first: boolean; wide: boolean; busy: boolean; onPress: () => void; /** Between the words and the button: how many people. */ children?: ReactNode }) {
  const { c } = useTheme()
  return (
    <View style={{ flex: wide ? (p.highlight ? 1.5 : 1) : undefined, minWidth: 0, backgroundColor: c.bg, padding: space.xl, gap: space.md, borderLeftWidth: wide && !first && !p.highlight ? 1 : 0, borderTopWidth: !wide && !first && !p.highlight ? 1 : 0, borderColor: c.line }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 24 }}>
        <Text variant="headline">{p.name}</Text>
        {mine ? <Badge label="Your plan" /> : null}
      </View>
      <View style={{ gap: space.sm, paddingTop: space.md }}>
        {price ? <View style={{ flexDirection: 'row', flexWrap: web ? undefined : 'wrap', alignItems: 'baseline', columnGap: 10 }} accessible accessibilityLabel={yearly ? `${price} per year` : price}>
          <Text variant="number" style={{ fontSize: 60, lineHeight: 62, letterSpacing: -2.6 }}>
            {price}
          </Text>
          {yearly ? (
            <Text variant="micro" tone="muted">
              per year
            </Text>
          ) : null}
        </View> : null}
        <Text variant="micro" tone="muted">
          {who}
        </Text>
      </View>
      <Text variant="bodyStrong" style={{ flexGrow: children ? undefined : 1, paddingBottom: children ? 0 : space.lg }}>
        {p.tagline}
      </Text>
      {children}
      {cta ? <Button label={cta.label} variant={p.highlight && !cta.disabled ? 'primary' : 'secondary'} disabled={cta.disabled} loading={busy} onPress={onPress} /> : null}
    </View>
  )
}

/** The button on one card, given the signed-in account's plan (null: not signed in, or billing not live). */
function ctaFor(p: PlanInfo, s: BillingStatus | null, step: PlanStep | null, people: number, mine: number, byCode: boolean): { label: string; disabled: boolean } {
  // No button offers to sell what cannot be bought: it asks for the code instead.
  const code = byCode && p.id === 'sepia' ? codeCta(people, s) : null
  if (code) return code
  if (!s || p.id === 'self') return { label: p.cta, disabled: false }
  if (p.id === 'free') return { label: s.people ? 'Included' : 'Your plan', disabled: true }
  if (!step) return { label: 'Your plan', disabled: true }
  // The first purchase keeps the plan's own words; everything after it says what the change is.
  return { label: step === 'buy' ? p.cta : step === 'elsewhere' ? (s.people ? `Change ${sourceAt((s.bought ?? s).source!)}` : 'Not available here yet') : stepLabel(step, people, mine), disabled: !buys(step) && !manages(step) }
}

/** The account's plan: what it is, when it renews or ends, payment problems, and manage / restore. */
function YourPlan({ status: s, store, busy, onManage, onRestore }: { status: BillingStatus; /** There is a store here: purchases can be managed and restored. */ store: boolean; busy: string | null; onManage: () => void; onRestore: () => void }) {
  const paid = s.plan !== 'free'
  const until = s.expiresAt ? day(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  let detail: string
  if (!paid) detail = coveredByOthers(s) ? "Covered by your household's plan." : s.status === 'refunded' ? 'Your plan was refunded. The free audit continues.' : renewalUnpaid(s) ? 'Your plan has stopped: its renewal has not been paid. The free audit continues.' : s.status === 'expired' ? 'Your plan has ended. The free audit continues. With a plan the letters start again.' : 'The audit is free. With a plan, Sepia writes to the brokers on its list.'
  else if (s.source === 'code') detail = codePlanLine(s)
  else if (s.status === 'billing_issue') detail = `A payment failed. Update it ${sourceAt(s.source ?? 'other')}${until ? `: your plan stays on until ${until}` : ''}.`
  else if (s.status === 'cancelled' || s.status === 'paused' || !s.willRenew) detail = until ? `Ends ${until}. It will not renew.` : 'It will not renew.'
  else detail = `${s.period === 'monthly' ? 'Monthly' : 'Yearly'}${until ? `, renews ${until}` : ''}. Billed through ${SOURCE_NAME[s.source ?? 'other']}.`
  const pending = s.pending ? `Changes to ${nameOf(s.pending.people)}${s.pending.period === 'monthly' ? ', monthly' : ''} at the next renewal.` : null
  return (
    <Section title="Your plan">
      <View style={{ gap: space.xs }}>
        <Text variant="bodyStrong">{nameOf(s.people)}</Text>
        <Text variant="callout" tone={s.status === 'billing_issue' ? 'danger' : 'muted'}>
          {detail}
        </Text>
        {pending ? (
          <Text variant="caption" tone="muted">
            {pending}
          </Text>
        ) : null}
        {s.sandbox && paid ? (
          <Text variant="caption" tone="muted">
            Test purchase (sandbox): nobody was charged.
          </Text>
        ) : null}
      </View>
      {store ? (
        <Actions>
          {(paid && s.source !== 'code') || s.managementUrl ? <Button label="Manage subscription" variant="secondary" size="sm" loading={busy === 'manage'} onPress={onManage} /> : null}
          <Button label="Restore purchases" variant={paid || s.managementUrl ? 'ghost' : 'secondary'} size="sm" loading={busy === 'restore'} onPress={onRestore} />
        </Actions>
      ) : null}
    </Section>
  )
}

function CompareRow({ cells, header, strong }: { cells: string[]; header?: boolean; strong?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={[styles.row, { borderColor: c.line }]}>
      {cells.map((cell, i) => (
        <View key={i} style={[styles.cell, i === 0 && styles.first]}>
          <Text variant={header ? 'micro' : i === 0 ? 'bodyStrong' : 'callout'} tone={header || !(strong || i === 0) ? 'muted' : 'ink'}>
            {cell}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** The plan names over their columns. */
function PlanNames() {
  const { c } = useTheme()
  const { wide } = useLayout()
  return (
    <View style={[styles.row, { borderColor: c.line }, wide && { borderTopWidth: 0 }]}>
      <View style={{ flexDirection: 'row', width: wide ? '62.5%' : '100%', marginLeft: wide ? '37.5%' : 0 }}>
      {COLUMNS.map((p) => (
        <View key={p.id} style={[wide ? styles.quarter : styles.cell, !wide && styles.narrow]}>
          <Text variant="micro" tone="muted" style={wide ? undefined : { fontSize: 11, lineHeight: 14 }} maxFontSizeMultiplier={1.3}>
            {/* On a phone a two-word name always breaks in two, so neighbours never read as one phrase. */}
            {wide ? p.name : p.name.replace(' ', '\n')}
          </Text>
        </View>
      ))}
      </View>
    </View>
  )
}

function FeatureRow({ f, wide }: { f: Feature; wide: boolean }) {
  const { c } = useTheme()
  return (
    <View style={[styles.row, { borderColor: c.line, flexDirection: wide ? 'row' : 'column' }]}>
      <View style={[wide ? [styles.cell, { flex: undefined, width: '37.5%' }] : { paddingTop: space.md }, { flexDirection: 'row', justifyContent: 'flex-start', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' }]}>
        <Text variant="callout">{f.label}</Text>
      </View>
      <View style={{ flexDirection: 'row', width: wide ? '62.5%' : undefined }}>
        {COLUMNS.map((p) => {
          const word = cellWord(f, f.plans[p.id])
          return (
            <View key={p.id} accessible accessibilityLabel={`${p.name}: ${word}`} style={[wide ? styles.quarter : styles.cell, !wide && styles.narrow]}>
              <Text variant="micro" tone={word === 'Yes' ? 'ink' : 'muted'} style={wide ? undefined : { fontSize: 11, lineHeight: 15 }}>
                {word}
              </Text>
            </View>
          )
        })}
      </View>
    </View>
  )
}

/** A cell in words, as on the site. A row for something not built yet says so in its cells, never "yes". */
const cellWord = (f: Feature, v: Cell) => (v === TESTING && !web ? SOME_SITES : typeof v === 'string' ? v : !v ? 'No' : f.soon ? 'Soon' : 'Yes')

const styles = StyleSheet.create({
  row: { flexDirection: 'row', borderTopWidth: 1 },
  cell: { flex: 1, paddingVertical: space.md, paddingRight: space.md, justifyContent: 'center' },
  first: { flex: 2.4 },
  quarter: { width: `${100 / COLUMNS.length}%`, paddingVertical: space.md, paddingRight: space.md, justifyContent: 'center' },
  narrow: { paddingRight: 6, paddingVertical: 10 },
})
