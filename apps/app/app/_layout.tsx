import { useEffect } from 'react'
import { Platform, Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Stack } from 'expo-router/stack'
import { router } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import * as Notifications from 'expo-notifications'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { QueryProvider } from '../src/api/QueryProvider'
import { SessionProvider, useSession } from '../src/auth/session'
import { SignupConsentSync } from '../src/auth/SignupConsentSync'
import { ConfirmProvider } from '../src/components/Confirm'
import { configureForegroundNotifications, refreshPush } from '../src/lib/push'
import { ProfileProvider } from '../src/profile/ProfileProvider'
import { useAppFonts } from '../src/theme/fonts'
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider'
import { fonts } from '../src/theme/tokens'

configureForegroundNotifications()
void SplashScreen.preventAutoHideAsync().catch(() => {})

/**
 * On the web a page can be opened directly: from an email, a bookmark, or by reloading it. There is then nothing to go
 * back to, and these pages have no tab bar, so there the arrow leads to the dashboard instead of being absent.
 */
function WebBack() {
  const { c } = useTheme()
  return (
    <Pressable role="link" accessibilityLabel="Back" hitSlop={12} onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))} style={{ marginLeft: 12, marginRight: 8 }}>
      <Ionicons name="arrow-back" size={24} color={c.ink} />
    </Pressable>
  )
}

function Navigator() {
  const { c } = useTheme()
  const session = useSession()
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
      <Stack
        screenOptions={{
          ...(Platform.OS === 'web' ? { headerLeft: () => <WebBack /> } : {}),
          headerShown: false,
          contentStyle: { backgroundColor: c.bg },
          headerStyle: { backgroundColor: c.bg },
          headerTintColor: c.ink,
          headerTitleStyle: { color: c.ink, fontFamily: fonts.semibold },
          headerShadowVisible: false,
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="register" options={{ animation: 'fade', title: 'Create your account' }} />
        <Stack.Screen name="sign-in" options={{ animation: 'fade', title: 'Sign in' }} />
        <Stack.Screen name="invite" options={{ animation: 'fade', title: 'Invite' }} />
        <Stack.Screen name="onboarding" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="pricing" options={{ animation: 'fade', title: 'Pricing' }} />
        <Stack.Screen name="family" options={{ animation: 'slide_from_right', title: 'Family' }} />
        <Stack.Screen name="delete-account" options={{ animation: 'slide_from_bottom', title: 'Delete' }} />
        <Stack.Screen name="goodbye" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="auth/callback" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen name="request/[ref]" options={{ headerShown: true, title: '', headerBackTitle: 'Back' }} />
        <Stack.Screen name="people-search" options={{ headerShown: true, title: 'People-search scan', headerBackTitle: 'Back' }} />
        <Stack.Screen name="your-information" options={{ headerShown: true, title: 'Your information', headerBackTitle: 'Back' }} />
        <Stack.Screen name="task/[id]" options={{ headerShown: true, title: 'Needs you', headerBackTitle: 'Back' }} />
        <Stack.Screen name="mailbox" options={{ headerShown: true, title: 'Mailbox', headerBackTitle: 'Back' }} />
        <Stack.Screen name="message/[id]" options={{ headerShown: true, title: 'Message', headerBackTitle: 'Back' }} />
        <Stack.Screen name="authorization" options={{ headerShown: true, title: 'Authorization', headerBackTitle: 'Back' }} />
        <Stack.Screen name="edit-profile" options={{ headerShown: true, title: 'Edit details', headerBackTitle: 'Back' }} />
        <Stack.Screen name="plan" options={{ animation: 'slide_from_right', title: 'Plan' }} />
        <Stack.Screen name="help" options={{ headerShown: true, title: 'Help', headerBackTitle: 'Back' }} />
        <Stack.Screen name="email-confirmed" options={{ animation: 'fade', title: 'Email confirmed' }} />
        <Stack.Screen name="shared" options={{ animation: 'fade', title: 'Sepia Privacy' }} />
      </Stack>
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
            <Navigator />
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
