import { Tabs } from 'expo-router/js-tabs'
import { useAuthGate } from '../../src/auth/guard'
import { TabBar } from '../../src/components/Nav'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'

/** The four places: along the bottom on phones. On wide screens each page draws them in a line at its top (components/Screen.tsx). */
export default function TabsLayout() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const { wide } = useLayout()
  if (gate) return gate
  return (
    <Tabs tabBar={(p) => (wide ? null : <TabBar state={p.state} emitter={p.emitter} navigateToTab={p.navigateToTab} />)} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }}>
      <Tabs.Screen name="home" options={{ title: 'Home' }} />
      <Tabs.Screen name="reports" options={{ title: 'Reports' }} />
      <Tabs.Screen name="information" options={{ title: 'Information' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  )
}
