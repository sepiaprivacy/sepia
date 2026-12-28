import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import { Stack } from 'expo-router/stack'
import { router, useSegments } from 'expo-router'
import { useReducedMotion } from 'react-native-reanimated'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { NavigationBar } from 'expo-navigation-bar'
import * as Notifications from 'expo-notifications'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { api } from '../src/api'
import { QueryProvider } from '../src/api/QueryProvider'
import { forgetEarlierInstall, SessionProvider, useSession } from '../src/auth/session'
import { CodeSync } from '../src/auth/CodeSync'
import { SignupConsentSync } from '../src/auth/SignupConsentSync'
import { BillingSync } from '../src/billing/BillingSync'
import { ConfirmProvider } from '../src/components/Confirm'
import { UpdateGate } from '../src/components/UpdateApp'
import { BackBar, Rail } from '../src/components/Nav'
import { PlainWords } from '../src/components/Text'
import { UnderButtons } from '../src/components/UnderButtons'
import { RailContext } from '../src/components/Screen'
import { clearExports } from '../src/lib/files'
import { barButtons, isFramed } from '../src/lib/bars'
import { alertPath, configureForegroundNotifications, refreshPush } from '../src/lib/push'
import { isFreshInstall, markInstalled } from '../src/lib/secure'
import { profileOf } from '../src/lib/alert-target'
import { ProfileProvider, useProfile } from '../src/profile/ProfileProvider'
import { useAppFonts } from '../src/theme/fonts'
import { PaletteOverride, ThemeProvider, useLayout, useTheme } from '../src/theme/ThemeProvider'
import { night } from '../src/theme/tokens'

configureForegroundNotifications()
void SplashScreen.preventAutoHideAsync().catch(() => {})
clearExports()

/** Pages that belong to the signed-in app: on wide screens they share the navigation rail. */
const IN_APP = new Set(['(tabs)', 'request', 'people-search', 'your-information', 'task', 'mailbox', 'message', 'authorization', 'edit-profile', 'plan', 'help', 'people', 'delete-account', 'activity', 'update', 'report'])
/** Pages opened from another one: a way back over them. */
const backTo = (title: string) => ({ headerShown: true, title, header: (p: { options: { title?: string; headerShadowVisible?: boolean } }) => <BackBar title={p.options.title} past={p.options.headerShadowVisible === true} /> })

/** The same over a page that opens with its answer on ink: the bar is part of that field. */
const onInk = {
  statusBarStyle: 'light' as const,
  header: (p: { options: { title?: string; headerShadowVisible?: boolean } }) => (
    <PaletteOverride palette={night}>
      <PlainWords.Provider value>
        <BackBar title={p.options.title} past={p.options.headerShadowVisible === true} />
      </PlainWords.Provider>
    </PaletteOverride>
  ),
}

function Navigator() {
  const { c } = useTheme()
  const session = useSession()
  const { wide } = useLayout()
  // With "Reduce Motion" on, pages change by a short fade on a phone; a system slide is what that setting is about.
  const still = useReducedMotion() && Platform.OS !== 'web'
  const back = (title: string, animation?: 'slide_from_right' | 'slide_from_bottom') => ({ ...backTo(title), ...(still ? { animation: 'fade' as const } : animation ? { animation } : null) })
  const segment: string = useSegments()[0] ?? ''
  // `none` is self mode, which has no sign-in. Pricing is public, and part of the app once you are signed in.
  const inside = session.status === 'signedIn' || session.status === 'none'
  const onTabs = segment === '(tabs)' && !wide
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
      <NavigationBar style={barButtons({ onTabs, scheme: isFramed(segment) ? 'light' : c.scheme })} />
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
            <Stack.Screen name="people" options={back('People', 'slide_from_right')} />
            <Stack.Screen name="delete-account" options={back('Delete', 'slide_from_bottom')} />
            <Stack.Screen name="goodbye" options={{ animation: 'fade', gestureEnabled: false }} />
            <Stack.Screen name="auth/callback" options={{ animation: 'fade' }} />
            <Stack.Screen name="auth/open" options={{ animation: 'fade', title: 'Sign in' }} />
            <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
            <Stack.Screen name="request/[ref]" options={back('')} />
            <Stack.Screen name="people-search" options={{ ...back('People-search sites'), ...onInk }} />
            <Stack.Screen name="your-information" options={back('Your information')} />
            <Stack.Screen name="task/[id]" options={back('Needs you')} />
            <Stack.Screen name="mailbox" options={back('Mailbox')} />
            <Stack.Screen name="message/[id]" options={back('Message')} />
            <Stack.Screen name="activity" options={back('Every step')} />
            <Stack.Screen name="update/[id]" options={back('Message')} />
            <Stack.Screen name="report/[kind]" options={back('Report')} />
            <Stack.Screen name="authorization" options={back('Authorization')} />
            <Stack.Screen name="edit-profile" options={back('Edit details')} />
            <Stack.Screen name="plan" options={back('Plan', 'slide_from_right')} />
            <Stack.Screen name="help" options={back('Help')} />
            <Stack.Screen name="email-confirmed" options={{ animation: 'fade', title: 'Email confirmed' }} />
            <Stack.Screen name="shared" options={{ animation: 'fade', title: 'Sepia Privacy' }} />
          </Stack>
          {/* The tab bar is behind the buttons itself, and sign-up and setup have their own colours (ink/Frame.tsx). */}
          {onTabs || isFramed(segment) ? null : <UnderButtons />}
        </View>
        </RailContext.Provider>
      </View>
    </>
  )
}

/**
 * Tapping an alert opens the card it is about, also when the tap is what started the app, and first the profile the card
 * belongs to (lib/alert-target.ts). The alert itself carries ids only, never words about the person. Waits until it is
 * known who is signed in and whom they manage: before that there is nothing to open.
 */
function AlertTaps() {
  const { status } = useSession()
  const { household, manageable, activeId, switchTo } = useProfile()
  const last = Notifications.useLastNotificationResponse()
  const known = status === 'none' || (status === 'signedIn' && household !== undefined)
  useEffect(() => {
    if (!last || !known) return
    Notifications.clearLastNotificationResponse()
    const { data, body } = last.notification.request.content
    const path = alertPath(data, body)
    void (async () => {
      const mine = manageable.map((m) => (m.isMe ? null : m.profileId))
      if (path.startsWith('/task/') && mine.some((id) => id !== activeId)) {
        const whose = await profileOf(activeId, [null, ...mine], (id) => api.task(path.slice('/task/'.length), id).then(() => true))
        if (whose !== undefined) await switchTo(whose)
      }
      router.push(path as never)
    })()
    // Once per tap: what changes while the card is looked for must not open it again.
  }, [last, known])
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
