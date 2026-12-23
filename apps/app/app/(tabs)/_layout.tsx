import { Tabs } from 'expo-router/js-tabs'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useAuditOnly, useDashboard } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { fonts, radius } from '../../src/theme/tokens'

type IconName = keyof typeof Ionicons.glyphMap

/** Bottom tabs on phones; a left rail on wide screens (web, tablets). Behind registration. */
export default function TabsLayout() {
  const gate = useAuthGate()
  if (gate) return gate
  return <AppTabs />
}

function AppTabs() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const dashboard = useDashboard()
  const auditOnly = useAuditOnly()
  const needs = dashboard.data?.tasks.length ?? 0
  const icon =
    (name: IconName, active: IconName) =>
    ({ color, focused, size }: { color: unknown; focused: boolean; size: number }) => <Ionicons name={focused ? active : name} color={typeof color === 'string' ? color : c.muted} size={size} />
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarPosition: wide ? 'left' : 'bottom',
        tabBarVariant: wide ? 'material' : 'uikit',
        tabBarLabelPosition: wide ? 'beside-icon' : 'below-icon',
        tabBarActiveTintColor: c.ink,
        tabBarInactiveTintColor: c.faint,
        tabBarActiveBackgroundColor: wide ? c.sunken : undefined,
        tabBarStyle: { backgroundColor: c.surface, borderColor: c.line, ...(wide ? { minWidth: 220, paddingTop: 24 } : {}) },
        tabBarLabelStyle: { fontFamily: fonts.mono, fontWeight: 'normal', fontSize: wide ? 12 : 10, lineHeight: wide ? 16 : 13, letterSpacing: 0.1, textTransform: 'uppercase' },
        tabBarItemStyle: wide ? { borderRadius: radius.sm, marginHorizontal: 12, overflow: 'hidden' } : undefined,
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarIcon: icon('home-outline', 'home'), tabBarBadge: needs || undefined, tabBarBadgeStyle: { backgroundColor: c.group.needs_you, color: c.accentInk } }} />
      <Tabs.Screen name="requests" options={{ title: 'Requests', ...(auditOnly ? { href: null } : {}), tabBarIcon: icon('list-outline', 'list') }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity', tabBarIcon: icon('pulse-outline', 'pulse') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: icon('settings-outline', 'settings') }} />
    </Tabs>
  )
}
