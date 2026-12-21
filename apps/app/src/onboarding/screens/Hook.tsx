import { useState } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { REGISTRY } from '../../data/brokerFacts'
import { Quill } from '../../guide/Quill'
import { needsSignIn } from '../../lib/config'
import { firstName } from '../../lib/format'
import { space } from '../../theme/tokens'
import { Cta, Headline, Lead, QuillSays, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'

export function WelcomeScreen({ ctl }: { ctl: OnboardingController }) {
  return (
    <Step
      center
      footer={
        <>
          <Cta label="Get started" onPress={ctl.next} />
          {needsSignIn ? <SecondaryCta label="I already have an account" onPress={() => router.push('/sign-in')} /> : null}
        </>
      }
    >
      <View style={{ alignItems: 'center', gap: space.lg }}>
        <Quill pose="waving" size={190} />
        <QuillSays>Hi, I'm Quill. I write the letters.</QuillSays>
      </View>
      <View style={{ gap: space.md }}>
        <Headline size="display" text="Your name is for sale. Let's take it back." highlight="take it back" />
        <Lead>
          {REGISTRY.brokers} registered data brokers buy and sell people's names, addresses, phone numbers and habits. Broker Hub gives you an agent that makes them delete yours.
        </Lead>
        <Text variant="caption" tone="faint">
          About 3 minutes to set up. Nothing is sent until you approve it.
        </Text>
      </View>
    </Step>
  )
}

export function NameScreen({ ctl }: { ctl: OnboardingController }) {
  const [touched, setTouched] = useState(false)
  const name = ctl.data.legalName
  const words = name.trim().split(/\s+/).filter(Boolean)
  const valid = name.trim().length >= 2 && name.trim().length <= 120 && words.length >= 2
  const error = touched && !valid ? (words.length < 2 ? 'Add your last name too — brokers file people by full name.' : 'Enter your full legal name.') : null
  return (
    <Step footer={<Cta label="Continue" disabled={!valid} onPress={ctl.next} />}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <Quill pose="neutral" size={96} />
      </View>
      <View style={{ gap: space.md }}>
        <Headline text="First things first: what's your full legal name?" highlight="full legal name" />
        <Lead>Brokers file you under the name on official records. Your letters will use it exactly as you type it.</Lead>
      </View>
      <Field
        label="Full legal name"
        value={name}
        onChangeText={(v) => ctl.update({ legalName: v })}
        onBlur={() => setTouched(true)}
        onSubmitEditing={() => valid && ctl.next()}
        placeholder="e.g. Jordan Alexis Rivera"
        autoComplete="name"
        textContentType="name"
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="next"
        autoFocus
        error={error}
        help={valid ? `Nice to meet you, ${firstName(name)}.` : 'Include any middle name you use on official documents.'}
      />
    </Step>
  )
}
