import { useEffect } from 'react'
import { Platform, View } from 'react-native'
import { Stack } from 'expo-router/stack'
import { router } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import * as Notifications from 'expo-notifications'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { QueryProvider } from '../src/api/QueryProvider'
import { SessionProvider } from '../src/auth/session'
import { SignupConsentSync } from '../src/auth/SignupConsentSync'
import { ConfirmProvider } from '../src/components/Confirm'
import { configureForegroundNotifications } from '../src/lib/push'
import { ProfileProvider } from '../src/profile/ProfileProvider'
import { useAppFonts } from '../src/theme/fonts'
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider'
import { fonts } from '../src/theme/tokens'

configureForegroundNotifications()
void SplashScreen.preventAutoHideAsync().catch(() => {})

function Navigator() {
  const { c } = useTheme()
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(c.bg).catch(() => {})
  }, [c.bg])
  useEffect(() => {
    if (Platform.OS === 'web') return
    // Tapping a push about a request opens it.
    const sub = Notifications.addNotificationResponseReceivedListener((res) => {
      const ref = res.notification.request.content.data?.ref
      if (typeof ref === 'string') router.push(`/request/${ref}`)
      else router.push('/')
    })
    return () => sub.remove()
  }, [])
  return (
    <>
      <StatusBar style={c.scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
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
