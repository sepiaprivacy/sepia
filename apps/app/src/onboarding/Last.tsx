import { useContext, type ReactNode } from 'react'
import { View } from 'react-native'
import { Stack } from 'expo-router/stack'
import { LogoMark } from '../components/Logo'
import { Screen } from '../components/Screen'
import { ProgressContext } from '../ink/Frame'
import { NATIVE } from '../lib/platform'

/**
 * The last steps of setup look like the app they lead into: the sentence at the left edge, the letter itself on plain ink, and one button.
 * The steps before them are the site's (src/ink/Frame.tsx). There is no way back from these: what comes before is signed.
 */
export function LastStep({ title, lead, ink, inkLabel, children }: { title: string; lead?: ReactNode; ink?: ReactNode; inkLabel?: string; children?: ReactNode }) {
  const at = useContext(ProgressContext)
  return (
    <>
      {/* The clock stands on paper here. */}
      {NATIVE ? <Stack.Screen options={{ statusBarStyle: 'dark' }} /> : null}
      <Screen
        title={title}
        lead={lead}
        ink={ink}
        inkLabel={inkLabel}
        top={
          <View style={{ marginBottom: 26, gap: 8 }}>
            <View style={{ alignSelf: 'flex-start', marginLeft: -3 }} accessible accessibilityLabel="Sepia Privacy">
              <LogoMark size={30} />
            </View>
            {at?.notice}
          </View>
        }
      >
        {children}
      </Screen>
    </>
  )
}
