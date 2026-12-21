import { Redirect } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useDashboard } from '../../src/api'
import { useSession } from '../../src/auth/session'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'

type IconName = keyof typeof Ionicons.glyphMap

/** Bottom tabs on phones; a left rail on wide screens (web, tablets). */
export default function TabsLayout() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const session = useSession()
  const dashboard = useDashboard()
  if (session.status === 'signedOut') return <Redirect href="/" />
  const needs = dashboard.data?.tasks.length ?? 0
  const icon =
    (name: IconName, active: IconName) =>
    ({ color, focused, size }: { color: unknown; focused: boolean; size: number }) => <Ionicons name={focused ? active : name} color={typeof color === "string" ? color : c.muted} size={size} />
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarPosition: wide ? 'left' : 'bottom',
        tabBarVariant: wide ? 'material' : 'uikit',
        tabBarLabelPosition: wide ? 'beside-icon' : 'below-icon',
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.muted,
        tabBarStyle: { backgroundColor: c.surface, borderColor: c.line, ...(wide ? { minWidth: 220, paddingTop: 24 } : {}) },
        tabBarLabelStyle: { fontWeight: '600' },
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarIcon: icon('home-outline', 'home'), tabBarBadge: needs || undefined, tabBarBadgeStyle: { backgroundColor: c.group.needs_you, color: '#fff' } }} />
      <Tabs.Screen name="requests" options={{ title: 'Requests', tabBarIcon: icon('list-outline', 'list') }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity', tabBarIcon: icon('pulse-outline', 'pulse') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: icon('settings-outline', 'settings') }} />
    </Tabs>
  )
}
