import { useEffect } from 'react'
import { Platform } from 'react-native'
import { Stack } from 'expo-router/stack'
import { router } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import * as Notifications from 'expo-notifications'
import * as SystemUI from 'expo-system-ui'
import { QueryProvider } from '../src/api/QueryProvider'
import { SessionProvider } from '../src/auth/session'
import { configureForegroundNotifications } from '../src/lib/push'
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider'

configureForegroundNotifications()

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
          headerTintColor: c.accent,
          headerTitleStyle: { color: c.ink },
          headerShadowVisible: false,
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="onboarding" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="sign-in" options={{ animation: 'fade' }} />
        <Stack.Screen name="pricing" options={{ animation: "fade" }} />
        <Stack.Screen name="auth/callback" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen name="request/[ref]" options={{ headerShown: true, title: '', headerBackTitle: 'Back' }} />
      </Stack>
    </>
  )
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <QueryProvider>
          <SessionProvider>
            <Navigator />
          </SessionProvider>
        </QueryProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
