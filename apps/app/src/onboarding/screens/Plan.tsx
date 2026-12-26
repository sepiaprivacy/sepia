import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Pressable, View } from 'react-native'
import { COUNSEL_REVIEWED, PACE } from '@sepia/brand'
import { LAWS } from '@sepia/core'
import { Disclosure } from '../../components/Disclosure'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { AUDIT_SITES } from '../../data/fieldSites'
import { NATIVE } from '../../lib/platform'
import { useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { Cta, Fact, Facts, Guide, Headline, Lead, Option, Reveal, Step } from '../components'
import { placeFor, placesFor } from '../places'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const JOBS: { title: string; body: string }[] = [
  { title: 'Letters', body: `Sends a deletion letter to every broker on its list that takes email, up to ${PACE.lettersPerDay} a day, from a mailbox used only for this.` },
  { title: 'Replies', body: 'Reads each reply, answers ID demands and refusals with fixed letters, and never sends a broker your ID.' },
  { title: 'Forms', body: `Tries brokers' web forms in its own browser and keeps a screenshot. ${NATIVE ? 'It does not work on every site: some block it.' : 'This part is in testing, and some sites block it.'} A form it cannot complete is tracked and tried again.` },
  { title: 'Follow-up', body: 'Keeps track of when each answer is due and sends a reminder and a final notice. If a broker bound by a law still refuses or stays silent, it prepares a complaint packet for you to file with the regulator yourself.' },
]

export function AgentScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  return (
    <Step footer={<Cta label="Set it up" onPress={ctl.next} />}>
      <Guide pose="writing" />
      <View style={{ gap: space.md }}>
        <Headline text={`Removal is ${who.your} agent's job.`} />
        <Lead>It runs on its own and asks you only when a person is needed. What it could not do is shown, not hidden.</Lead>
      </View>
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

export function JurisdictionScreen({ ctl, onContinue, saving }: { ctl: OnboardingController; onContinue: () => void; saving: boolean }) {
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
    if (!choosing && picked.current) change.current?.focus?.()
  }, [choosing])
  const list = useMemo(() => placesFor(query), [query])
  const place = placeFor(selected, ctl.data.region)
  const law = selected ? LAWS[selected] : null
  const open = choosing || !law
  return (
    <Step
      footer={
        open ? undefined : ctl.auditOnly ? (
          <Cta label="Continue" loading={saving} onPress={onContinue} />
        ) : (
          <>
            {/* The press sends their details to other companies, so the button and the line above it say so. */}
            <Text variant="caption" tone="muted" center>
              This types {who.your} name and place into {AUDIT_SITES.length} people-search sites.
            </Text>
            <Cta label="Start the free audit" loading={saving} onPress={onContinue} />
          </>
        )
      }
    >
      <View style={{ gap: space.md }}>
        <Headline text={who.dep ? `Where does ${who.first} live?` : 'Where do you live?'} />
        <Lead>{ctl.auditOnly ? 'The place helps find the right listings. Sites that search by place get your city and state.' : <>Where {who.dep ? `${who.first} lives` : 'you live'} decides which privacy law the letters name, if Sepia has one on file. The place also helps find the right listings.</>}</Lead>
        <Disclosure field="jurisdiction" />
      </View>
      {open ? (
        <>
          <Field label="Search" value={query} onChangeText={setQuery} placeholder="State or country" autoCorrect={false} autoCapitalize="none" />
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
              <Disclosure field="place" />
            </View>
          </View>
        </Reveal>
      )}
    </Step>
  )
}
