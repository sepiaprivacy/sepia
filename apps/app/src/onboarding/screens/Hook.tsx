import { useState } from 'react'
import { Disclosure } from '../../components/Disclosure'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { COVERAGE_LABEL } from '../../data/brokerFacts'
import { inkName, MADE_UP, MADE_UP_BUT_YOURS } from '../../ink/read'
import { Aside, Cta, Headline, Lead, Opening, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'
import { useLayout } from '../../theme/ThemeProvider'

/** First screen after registration (or after adding a dependent). */
export function WelcomeScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  if (ctl.auditOnly) {
    return (
      <Step scene={{ kind: 'gap' }} ink="tall" read={{ label: MADE_UP }} footer={<Cta label="Let's look" onPress={ctl.next} />}>
        <Opening>
          <Headline text="See where" quiet="you are listed." />
          <Lead>Your name, where you live, and a few optional details. Then Sepia searches people-search sites and shows you what it finds, with screenshots. It sends no letter and submits no form.</Lead>
        </Opening>
        <Aside>Your name and place are typed into the sites that are searched. Nothing goes to Sepia Privacy.</Aside>
      </Step>
    )
  }
  return (
    <Step scene={{ kind: 'gap' }} ink="tall" read={{ label: MADE_UP }} footer={<Cta label={who.dep ? `Set up ${who.first}` : "Let's begin"} onPress={ctl.next} />}>
      <Opening>
        {who.dep ? (
          <>
            <Headline text={`Let's take ${who.first}'s name`} quiet="off the market." />
            <Lead>
              The same steps as yours. You answer for {who.first}, and you sign the authorization on their behalf.
            </Lead>
          </>
        ) : (
          <>
            <Headline text="You're in." quiet="Now let's take your name back." />
            <Lead>
              Sepia has {COVERAGE_LABEL} data brokers and people-search sites on its list: companies that buy and sell names, addresses, phone numbers and habits. Two questions, and you see where you are listed. Then, if you want, Sepia asks them to delete it.
            </Lead>
          </>
        )}
      </Opening>
      <Aside>
        {who.dep
          ? `The audit is free. It searches people-search sites for ${who.first}'s name and place. No letter or opt-out is sent until you approve it.`
          : 'The audit is free. It searches people-search sites for your name and place. No letter or opt-out is sent until you approve it.'}
      </Aside>
    </Step>
  )
}

export function NameScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  const { phone, height, wide } = useLayout()
  const [touched, setTouched] = useState(false)
  const name = ctl.data.legalName
  const words = name.trim().split(/\s+/).filter(Boolean)
  const valid = name.trim().length >= 2 && name.trim().length <= 120 && words.length >= 2
  const error = touched && !valid ? (words.length === 1 ? 'Add the last name too. Brokers file people by full name.' : 'Enter the full legal name.') : null
  const submit = () => (valid ? ctl.next() : setTouched(true))
  return (
    <Step scene={{ kind: 'line', text: inkName(name) }} read={{ label: name.trim() ? MADE_UP_BUT_YOURS(who.dep, wide) : MADE_UP }} folds footer={<Cta label="Continue" onPress={submit} />}>
      <Opening>
        <Headline small text={who.dep ? `What's ${who.first}'s full legal name?` : "What's your full legal name?"} quiet="Check the spelling." />
        <Lead>
          {ctl.auditOnly ? 'These sites file people under the name on official records, so use that one.' : `Brokers file people under the name on official records. ${who.Your} letters will use it exactly as typed here.`}
        </Lead>
      </Opening>
      <Field
        label={who.dep ? `${who.first}'s full legal name` : 'Full legal name'}
        value={name}
        onChangeText={(v) => ctl.update({ legalName: v })}
        onBlur={() => setTouched(!!name.trim())}
        onSubmitEditing={submit}
        placeholder={who.dep ? 'e.g. Maya Grace Rivera' : 'e.g. Jordan Alexis Rivera'}
        autoComplete={who.dep ? 'off' : 'name'}
        textContentType={who.dep ? 'none' : 'name'}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="next"
        // On a small phone the keyboard would push the question itself off the screen.
        autoFocus={!name && !(phone && height < 740)}
        error={error}
        help="Include any middle name used on official documents."
      />
      <Disclosure field="legalName" />
      <Text variant="callout" tone="muted">
        {who.dep ? 'Add only someone you may legally act for.' : 'Use your own name: Sepia works only for you and for people you may legally act for.'}
      </Text>
    </Step>
  )
}
