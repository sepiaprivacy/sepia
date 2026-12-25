import { useEffect } from 'react'
import { Platform, View } from 'react-native'
import { Stack } from 'expo-router/stack'
import { router, useSegments } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import * as Notifications from 'expo-notifications'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { QueryProvider } from '../src/api/QueryProvider'
import { SessionProvider, useSession } from '../src/auth/session'
import { CodeSync } from '../src/auth/CodeSync'
import { SignupConsentSync } from '../src/auth/SignupConsentSync'
import { ConfirmProvider } from '../src/components/Confirm'
import { UpdateGate } from '../src/components/UpdateApp'
import { BackBar, Rail } from '../src/components/Nav'
import { RailContext } from '../src/components/Screen'
import { configureForegroundNotifications, refreshPush } from '../src/lib/push'
import { ProfileProvider } from '../src/profile/ProfileProvider'
import { useAppFonts } from '../src/theme/fonts'
import { ThemeProvider, useLayout, useTheme } from '../src/theme/ThemeProvider'

configureForegroundNotifications()
void SplashScreen.preventAutoHideAsync().catch(() => {})

/** Pages that belong to the signed-in app: on wide screens they share the navigation rail. */
const IN_APP = new Set(['(tabs)', 'request', 'people-search', 'your-information', 'task', 'mailbox', 'message', 'authorization', 'edit-profile', 'plan', 'help', 'family', 'delete-account'])
/** Pages opened from another one: a way back over them. */
const back = (title: string) => ({ headerShown: true, title, header: () => <BackBar /> })

function Navigator() {
  const { c } = useTheme()
  const session = useSession()
  const { wide } = useLayout()
  const segment: string = useSegments()[0] ?? ''
  // `none` is self mode, which has no sign-in. Pricing is public, and part of the app once you are signed in.
  const inside = session.status === 'signedIn' || session.status === 'none'
  const rail = wide && inside && (IN_APP.has(segment) || segment === 'pricing')
  useEffect(() => {
    // Signed in: make sure this phone is still registered for alerts (a token can change; a failed try is repeated).
    if (session.status === 'signedIn') void refreshPush()
  }, [session.status])
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(c.bg).catch(() => {})
  }, [c.bg])
  useEffect(() => {
    if (Platform.OS === 'web') return
    // Tapping a push about a request opens it.
    // Tapping an alert opens the card it is about. The alert itself carries ids only, never words about the person.
    const sub = Notifications.addNotificationResponseReceivedListener((res) => {
      const data = res.notification.request.content.data
      if (typeof data?.taskId === 'string') router.push(`/task/${data.taskId}`)
      else if (typeof data?.ref === 'string') router.push(`/request/${data.ref}`)
      else router.push('/')
    })
    return () => sub.remove()
  }, [])
  return (
    <>
      <StatusBar style={c.scheme === 'dark' ? 'light' : 'dark'} />
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.bg }}>
        {rail ? <Rail /> : null}
        <RailContext.Provider value={rail}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="register" options={{ animation: 'fade', title: 'Create your account' }} />
            <Stack.Screen name="sign-in" options={{ animation: 'fade', title: 'Sign in' }} />
            <Stack.Screen name="invite" options={{ animation: 'fade', title: 'Invite' }} />
            <Stack.Screen name="onboarding" options={{ animation: 'fade', gestureEnabled: false }} />
            <Stack.Screen name="pricing" options={{ animation: 'fade', title: 'Pricing' }} />
            <Stack.Screen name="family" options={{ ...back('Family'), animation: 'slide_from_right' }} />
            <Stack.Screen name="delete-account" options={{ ...back('Delete'), animation: 'slide_from_bottom' }} />
            <Stack.Screen name="goodbye" options={{ animation: 'fade', gestureEnabled: false }} />
            <Stack.Screen name="auth/callback" options={{ animation: 'fade' }} />
            <Stack.Screen name="auth/open" options={{ animation: 'fade', title: 'Sign in' }} />
            <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
            <Stack.Screen name="request/[ref]" options={back('')} />
            <Stack.Screen name="people-search" options={back('People-search scan')} />
            <Stack.Screen name="your-information" options={back('Your information')} />
            <Stack.Screen name="task/[id]" options={back('Needs you')} />
            <Stack.Screen name="mailbox" options={back('Mailbox')} />
            <Stack.Screen name="message/[id]" options={back('Message')} />
            <Stack.Screen name="authorization" options={back('Authorization')} />
            <Stack.Screen name="edit-profile" options={back('Edit details')} />
            <Stack.Screen name="plan" options={{ ...back('Plan'), animation: 'slide_from_right' }} />
            <Stack.Screen name="help" options={back('Help')} />
            <Stack.Screen name="email-confirmed" options={{ animation: 'fade', title: 'Email confirmed' }} />
            <Stack.Screen name="shared" options={{ animation: 'fade', title: 'Sepia Privacy' }} />
          </Stack>
        </View>
        </RailContext.Provider>
      </View>
    </>
  )
}

function Root() {
  const { c } = useTheme()
  const fontsReady = useAppFonts()
  useEffect(() => {
    if (fontsReady) void SplashScreen.hideAsync().catch(() => {})
  }, [fontsReady])
  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: c.bg }} />
  return (
    <QueryProvider>
      <SessionProvider>
        <ProfileProvider>
          <ConfirmProvider>
            <SignupConsentSync />
            <CodeSync />
            <UpdateGate>
              <Navigator />
            </UpdateGate>
          </ConfirmProvider>
        </ProfileProvider>
      </SessionProvider>
    </QueryProvider>
  )
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Root />
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
