import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Pressable, View } from 'react-native'
import { COUNSEL_REVIEWED, PACE } from '@sepia/brand'
import { LAWS } from '@sepia/core'
import { planOn } from '../../billing/offer'
import { useBilling } from '../../billing/useBilling'
import { Disclosure } from '../../components/Disclosure'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { AUDIT_SITES } from '../../data/fieldSites'
import { NATIVE } from '../../lib/platform'
import { useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { inkName, lettersTo, MADE_UP_BUT_YOURS, searchedFor } from '../../ink/read'
import { Beside, Cta, Fact, Facts, Headline, Lead, Opening, Option, Reveal, Step } from '../components'
import { placeFor, placesFor } from '../places'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const JOBS: { title: string; body: string }[] = [
  { title: 'Letters', body: `Sends a deletion letter to every broker on its list that takes email, up to ${PACE.lettersPerDay} a day, from a mailbox used only for this.` },
  { title: 'Replies', body: 'Reads each reply, answers ID demands and refusals with fixed letters, and never sends a broker your ID.' },
  { title: 'Forms', body: `Tries brokers' web forms in its own browser and keeps a screenshot. ${NATIVE ? 'It does not work on every site: some block it.' : 'This part is in testing, and some sites block it.'} A form it cannot complete is tracked and tried again.` },
  { title: 'Follow-up', body: 'Keeps track of when each answer is due and sends a reminder and a final notice. If a broker bound by a law still refuses or stays silent, it prepares a complaint packet for you to file with the regulator yourself.' },
]

/** `planSeen`: they come from the plan page. A plan that is on already is not shown to them a second time. */
export function AgentScreen({ ctl, planSeen }: { ctl: OnboardingController; planSeen?: boolean }) {
  const who = useWho(ctl.data.legalName)
  const { status } = useBilling()
  const on = planSeen && status ? planOn(status) : null
  const go = () => {
    if (!on) return ctl.next()
    ctl.update({ plan: 'sepia', people: on === 'theirs' ? 1 : status!.people })
    ctl.go(ctl.steps[ctl.steps.indexOf('plan') + 1]!)
  }
  return (
    <Step scene={{ kind: 'companies', bright: [], struck: [] }} read={lettersTo(ctl.data.jurisdiction)} footer={<Cta label="Set it up" onPress={go} />}>
      <Opening>
        <Headline small text="Removal is" quiet={`${who.your} agent's job.`} />
        <Lead>It runs on its own and asks you only when a person is needed. What it could not do is shown, not hidden.</Lead>
      </Opening>
      <Facts>
        {JOBS.map((j) => (
          <Fact key={j.title} k={j.title}>
            {j.body}
          </Fact>
        ))}
      </Facts>
    </Step>
  )
}

export function JurisdictionScreen({ ctl, onContinue, saving, error }: { ctl: OnboardingController; onContinue: () => void; saving: boolean; error: string | null }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const [query, setQuery] = useState('')
  const selected = ctl.data.jurisdiction
  // Once a place is chosen the long list folds away, and what follows from the choice takes its room.
  const [choosing, setChoosing] = useState(!selected)
  const change = useRef<ComponentRef<typeof Pressable>>(null)
  const picked = useRef(false)
  useEffect(() => {
    // The row that was pressed is gone: keep a keyboard or a screen reader where the choice now stands.
    // Without scrolling: the page starts at its top again, where the place now stands on the ink.
    if (!choosing && picked.current) (change.current as { focus?: (o?: object) => void } | null)?.focus?.({ preventScroll: true })
  }, [choosing])
  const list = useMemo(() => placesFor(query), [query])
  const place = placeFor(selected, ctl.data.region)
  const law = selected ? LAWS[selected] : null
  const open = choosing || !law
  const name = ctl.data.legalName.trim().replace(/\s+/g, ' ')
  const searched = searchedFor({ ...ctl.data, region: place?.region ?? null })
  return (
    <Step
      scene={open || !place ? { kind: 'line', text: inkName(name) } : { kind: 'map', place: place.key, mine: `${name} ${place.region ?? place.label}` }}
      read={open ? (name ? { label: MADE_UP_BUT_YOURS(who.dep) } : undefined) : { label: 'The audit searches for', value: searched, state: law.binding ? law.short : undefined, quiet: true }}
      ink={open ? 'low' : 'mid'}
      page={open ? 'choose' : 'chosen'}
      footer={
        open ? undefined : ctl.auditOnly ? (
          <>
            {error ? <Beside danger>{error}</Beside> : null}
            <Cta label="Continue" loading={saving} onPress={onContinue} />
          </>
        ) : (
          <>
            {error ? <Beside danger>{error}</Beside> : null}
            {/* The press sends their details to other companies, so the button and the line above it say so. */}
            <Text variant="caption" tone="muted" center style={{ width: '100%' }}>
              This types {who.your} name and place into {AUDIT_SITES.length} people-search sites.
            </Text>
            <Cta label="Start the free audit" loading={saving} onPress={onContinue} />
          </>
        )
      }
    >
      <Opening>
        <Headline small text={who.dep ? `Where does ${who.first} live?` : 'Where do you live?'} quiet={ctl.auditOnly ? undefined : 'The law depends on it.'} />
        <Lead>{ctl.auditOnly ? 'The place helps find the right listings. Sites that search by place get your city and state.' : `${who.Your} letters name the privacy law for that place, if Sepia has one on file. The place also helps find the right listings.`}</Lead>
      </Opening>
      {open ? (
        <>
          <View style={{ gap: space.sm }}>
            <Field label="Search" value={query} onChangeText={setQuery} placeholder="State or country" autoCorrect={false} autoCapitalize="none" />
            {/* What was searched for stands right under the field: on a phone the keyboard leaves room for one row. */}
            {query ? null : <Disclosure field="jurisdiction" />}
          </View>
          <View role="radiogroup" accessibilityLabel={who.dep ? `Where ${who.first} lives` : 'Where you live'}>
            {list.map((l, i) => (
              <Option
                key={l.key}
                label={l.label}
                detail={l.detail}
                selected={place?.key === l.key}
                last={i === list.length - 1}
                onPress={() => {
                  ctl.update({ jurisdiction: l.jurisdiction, region: l.region })
                  picked.current = true
                  setQuery('')
                  setChoosing(false)
                }}
              />
            ))}
            {list.length ? null : <Text tone="muted">No place by that name. Try the full name of the state or country.</Text>}
          </View>
          {query ? <Disclosure field="jurisdiction" /> : null}
        </>
      ) : (
        <Reveal delay={0} key={place?.key ?? law.id}>
          <View style={{ gap: space.xl }}>
            <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line, paddingVertical: space.md, gap: space.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md }}>
                <Text variant="headline" role={undefined} style={{ flex: 1 }}>
                  {place?.label ?? law.place}
                </Text>
                <Pressable ref={change} role="button" accessibilityLabel={`Change the place, now ${place?.label ?? law.place}`} onPress={() => setChoosing(true)} style={{ minHeight: 44, justifyContent: 'center', paddingLeft: space.md }}>
                  <Text variant="micro" style={{ fontSize: 13, textDecorationLine: 'underline' }}>
                    Change
                  </Text>
                </Pressable>
              </View>
              {ctl.auditOnly ? null : (
              <View style={{ gap: space.xs, paddingBottom: space.xs }}>
                <Text variant="callout" style={{ fontWeight: '500' }}>
                  {law.binding ? `${law.name} (${law.short})` : 'No state privacy law on file'}
                </Text>
                <Text variant="callout" tone="muted">
                  {law.binding
                    ? `${who.Your} letters name this law and ask for an answer within ${law.region === 'EU' || law.region === 'UK' ? 'one month' : `${law.responseDays} days`}. Your agent tracks that date.${COUNSEL_REVIEWED ? '' : " A lawyer has not reviewed Sepia's law table yet."}`
                    : `Sepia has no privacy law on file for ${place?.region ? place.label : 'your state'}. ${who.Your} letters are polite requests: one reminder and no threat. A broker may decline or not answer, and Sepia will tell you when one does.`}
                </Text>
              </View>
              )}
            </View>
            <View style={{ gap: space.sm }}>
              <Field label="City (optional)" value={ctl.data.city} onChangeText={(city) => ctl.update({ city })} placeholder="e.g. Springfield" help={`Tells ${who.you} apart from people with the same name.`} autoComplete="postal-address-locality" textContentType="addressCity" />
              {/* One line for both: the city just above, and the state or country chosen before it. */}
              <Disclosure field={['place', 'jurisdiction']} />
            </View>
          </View>
        </Reveal>
      )}
    </Step>
  )
}
