import { Tabs } from 'expo-router/js-tabs'
import { useAuthGate } from '../../src/auth/guard'
import { TabBar } from '../../src/components/Nav'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'

/** Bottom tabs on phones. On wide screens the rail is drawn once, around every page of the app (app/_layout.tsx). */
export default function TabsLayout() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const { wide } = useLayout()
  if (gate) return gate
  return (
    <Tabs tabBar={(p) => (wide ? null : <TabBar state={p.state} emitter={p.emitter} navigateToTab={p.navigateToTab} />)} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }}>
      <Tabs.Screen name="home" options={{ title: 'Home' }} />
      <Tabs.Screen name="requests" options={{ title: 'Requests' }} />
      <Tabs.Screen name="progress" options={{ title: 'Progress' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  )
}
