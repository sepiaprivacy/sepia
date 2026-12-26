import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import { Stack } from 'expo-router/stack'
import { router, useSegments } from 'expo-router'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { NavigationBar } from 'expo-navigation-bar'
import * as Notifications from 'expo-notifications'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { QueryProvider } from '../src/api/QueryProvider'
import { forgetEarlierInstall, SessionProvider, useSession } from '../src/auth/session'
import { CodeSync } from '../src/auth/CodeSync'
import { SignupConsentSync } from '../src/auth/SignupConsentSync'
import { BillingSync } from '../src/billing/BillingSync'
import { ConfirmProvider } from '../src/components/Confirm'
import { UpdateGate } from '../src/components/UpdateApp'
import { BackBar, Rail } from '../src/components/Nav'
import { RailContext } from '../src/components/Screen'
import { clearExports } from '../src/lib/files'
import { barButtons } from '../src/lib/bars'
import { alertPath, configureForegroundNotifications, refreshPush } from '../src/lib/push'
import { isFreshInstall, markInstalled } from '../src/lib/secure'
import { ProfileProvider } from '../src/profile/ProfileProvider'
import { useAppFonts } from '../src/theme/fonts'
import { ThemeProvider, useLayout, useTheme } from '../src/theme/ThemeProvider'

configureForegroundNotifications()
void SplashScreen.preventAutoHideAsync().catch(() => {})
clearExports()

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
  return (
    <>
      <NavigationBar style={barButtons({ onTabs: segment === '(tabs)' && !wide, scheme: c.scheme })} />
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.bg }}>
        {rail ? <Rail /> : null}
        <RailContext.Provider value={rail}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Stack screenOptions={{ headerShown: false, statusBarStyle: c.scheme === 'dark' ? 'light' : 'dark', contentStyle: { backgroundColor: c.bg } }}>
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

/**
 * Tapping an alert opens the card it is about, also when the tap is what started the app. The alert itself carries ids
 * only, never words about the person. Waits until it is known who is signed in: before that there is nothing to open.
 */
function AlertTaps() {
  const { status } = useSession()
  const last = Notifications.useLastNotificationResponse()
  useEffect(() => {
    if (!last || (status !== 'signedIn' && status !== 'none')) return
    Notifications.clearLastNotificationResponse()
    router.push(alertPath(last.notification.request.content.data) as never)
  }, [last, status])
  return null
}

/** Once, before anything reads what the phone keeps. True when the pages may be drawn. */
function useCleanInstall(): boolean {
  const [ready, setReady] = useState(() => !isFreshInstall())
  useEffect(() => {
    if (!ready) void forgetEarlierInstall().then(markInstalled).finally(() => setReady(true))
  }, [ready])
  return ready
}

function Root() {
  const { c } = useTheme()
  const fontsReady = useAppFonts()
  const clean = useCleanInstall()
  const ready = fontsReady && clean
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => {})
  }, [ready])
  if (!ready) return <View style={{ flex: 1, backgroundColor: c.bg }} />
  return (
    <QueryProvider>
      <SessionProvider>
        <ProfileProvider>
          <ConfirmProvider>
            <SignupConsentSync />
            <CodeSync />
            {Platform.OS === 'web' ? null : <AlertTaps />}
            {Platform.OS === 'web' ? null : <BillingSync />}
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
