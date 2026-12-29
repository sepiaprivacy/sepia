import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { Text } from '../components/Text'
import { haptics } from '../lib/haptics'
import { memberFirstName, useProfile } from './ProfileProvider'

/**
 * Whose page this is, for somebody who looks after others: their names in a row, over the sentence. `everyone`: Home has one more,
 * for all of them at once. Not there for one person alone.
 */
export function People({ everyone }: { everyone?: { on: boolean; set: (on: boolean) => void } }) {
  const { manageable, activeId, switchTo } = useProfile()
  if (!manageable.some((m) => !m.isMe)) return null
  const all = everyone?.on === true
  const word = (key: string, label: string, on: boolean, says: string, press: () => void) => (
    <Pressable key={key} role="button" aria-pressed={on} accessibilityState={{ selected: on }} accessibilityLabel={says} onPress={press} style={{ minHeight: 44, justifyContent: 'center' }}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text tone={on ? 'ink' : 'muted'} style={{ fontWeight: on ? '500' : '400', textDecorationLine: !on && (pressed || hovered) ? 'underline' : 'none' }}>
          {label}
        </Text>
      )}
    </Pressable>
  )
  return (
    <View role="group" aria-label="Whose page" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, marginTop: -6, marginBottom: 10 }}>
      {everyone ? word('all', 'Everyone', all, 'Everyone', () => everyone.set(true)) : null}
      {manageable.map((m) =>
        word(m.profileId, m.isMe ? 'You' : memberFirstName(m), !all && (m.isMe ? !activeId : activeId === m.profileId), m.isMe ? 'Your own page' : `The page of ${memberFirstName(m)}`, () => {
          haptics.select()
          everyone?.set(false)
          // Somebody who is not set up goes through setup first; the gate decides.
          void switchTo(m.isMe ? null : m.profileId).then(() => (m.onboardingStep === 'profile' ? router.replace('/') : undefined))
        }),
      )}
    </View>
  )
}
