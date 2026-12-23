import { useState } from 'react'
import { View } from 'react-native'
import { Disclosure } from '../../components/Disclosure'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { COVERAGE_LABEL } from '../../data/brokerFacts'
import { Sepia } from '../../guide/Sepia'
import { firstName } from '../../lib/format'
import { Cta, Headline, Lead, SepiaSays, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'
import { space } from '../../theme/tokens'

/** First screen after registration (or after adding a dependent). */
export function WelcomeScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  if (ctl.auditOnly) {
    return (
      <Step center footer={<Cta label="Let's look" onPress={ctl.next} />}>
        <View style={{ alignItems: 'center', gap: space.lg }}>
          <Sepia pose="waving" size={180} />
          <SepiaSays>Hi, I'm Sepia. Let's see who lists you.</SepiaSays>
        </View>
        <View style={{ gap: space.md }}>
          <Headline size="display" text="See where you are listed." highlight="where you are listed" />
          <Lead>Your name, where you live, and a few optional details. Then Sepia searches people-search sites and shows you what it finds, with screenshots. It sends no letter and submits no form.</Lead>
          <Text variant="caption" tone="faint">
            Your name and place are typed into the sites that are searched. Nothing goes to Sepia Privacy.
          </Text>
        </View>
      </Step>
    )
  }
  return (
    <Step center footer={<Cta label={who.dep ? `Set up ${who.first}` : "Let's begin"} onPress={ctl.next} />}>
      <View style={{ alignItems: 'center', gap: space.lg }}>
        <Sepia pose={who.dep ? 'shield' : 'waving'} size={180} />
        <SepiaSays>{who.dep ? `I'll write ${who.first}'s letters too.` : "Hi, I'm Sepia. I write the letters."}</SepiaSays>
      </View>
      <View style={{ gap: space.md }}>
        {who.dep ? (
          <>
            <Headline size="display" text={`Let's take ${who.first}'s name off the market.`} highlight="off the market" />
            <Lead>
              The same steps as yours. You answer for {who.first}, and you sign the authorization on their behalf.
            </Lead>
          </>
        ) : (
          <>
            <Headline size="display" text="You're in. Now let's take your name back." highlight="take your name back" />
            <Lead>
              Sepia has {COVERAGE_LABEL} data brokers and people-search sites on its list: companies that buy and sell names, addresses, phone numbers and habits. Two questions, and you see where you are listed. Then, if you want, Sepia asks them to delete it.
            </Lead>
          </>
        )}
        <Text variant="caption" tone="faint">
          {who.dep
            ? `The audit is free. It searches people-search sites for ${who.first}'s name and place. No letter or opt-out is sent until you approve it.`
            : 'The audit is free. It searches people-search sites for your name and place. No letter or opt-out is sent until you approve it.'}
        </Text>
      </View>
    </Step>
  )
}

export function NameScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  const [touched, setTouched] = useState(false)
  const name = ctl.data.legalName
  const words = name.trim().split(/\s+/).filter(Boolean)
  const valid = name.trim().length >= 2 && name.trim().length <= 120 && words.length >= 2
  const error = touched && !valid ? (words.length < 2 ? 'Add the last name too. Brokers file people by full name.' : 'Enter the full legal name.') : null
  return (
    <Step footer={<Cta label="Continue" disabled={!valid} onPress={ctl.next} />}>
      <Sepia pose="neutral" size={96} />
      <View style={{ gap: space.md }}>
        {who.dep ? (
          <Headline text={`What's ${who.first}'s full legal name?`} highlight="full legal name" />
        ) : (
          <Headline text="First things first: what's your full legal name?" highlight="full legal name" />
        )}
        <Lead>
          {ctl.auditOnly ? 'These sites file people under the name on official records, so use that one and check the spelling.' : `Brokers file people under the name on official records. ${who.Your} letters will use it exactly as typed here, so check the spelling.`}{' '}
          {who.dep ? 'Add only someone you may legally act for.' : 'Use your own name: Sepia works only for you and for people you may legally act for.'}
        </Lead>
      </View>
      <Field
        label={who.dep ? `${who.first}'s full legal name` : 'Full legal name'}
        value={name}
        onChangeText={(v) => ctl.update({ legalName: v })}
        onBlur={() => setTouched(true)}
        onSubmitEditing={() => valid && ctl.next()}
        placeholder={who.dep ? 'e.g. Maya Grace Rivera' : 'e.g. Jordan Alexis Rivera'}
        autoComplete={who.dep ? 'off' : 'name'}
        textContentType={who.dep ? 'none' : 'name'}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="next"
        autoFocus={!name}
        error={error}
        help={valid ? (who.dep ? `${firstName(name)} it is.` : `Nice to meet you, ${firstName(name)}.`) : 'Include any middle name used on official documents.'}
      />
      <Disclosure field="legalName" />
    </Step>
  )
}
