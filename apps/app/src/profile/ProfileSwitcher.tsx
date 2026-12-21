import { useState } from 'react'
import { Modal, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HouseholdMember } from '@sepia/contracts'
import { Text } from '../components/Text'
import { Avatar, Button } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { memberFirstName, useProfile } from './ProfileProvider'

const label = (m: HouseholdMember) => (m.isMe ? 'You' : (m.name ?? 'Family member'))

/**
 * "Viewing: Maya ▾" — a compact switcher for people who manage dependents. Choosing a profile sets the active profile
 * (the X-Sepia-Profile header on every customer call) and reloads what's on screen. Hidden when there is no one else
 * you can open.
 */
export function ProfileSwitcher() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { manageable, viewing, activeId, switchTo } = useProfile()
  const [open, setOpen] = useState(false)
  if (manageable.filter((m) => !m.isMe).length === 0) return null
  const current = viewing && activeId ? viewing : manageable.find((m) => m.isMe)
  const currentName = current?.isMe ? 'You' : memberFirstName(current, 'Family member')
  const choose = async (m: HouseholdMember) => {
    haptics.select()
    setOpen(false)
    await switchTo(m.isMe ? null : m.profileId)
    // A dependent who hasn't finished setting up goes through onboarding; the gate decides.
    router.replace('/')
  }
  return (
    <>
      <Pressable
        role="button"
        accessibilityLabel={`Viewing ${currentName === 'You' ? 'your profile' : `${currentName}'s profile`}. Switch profile`}
        aria-haspopup="menu"
        onPress={() => {
          haptics.tap()
          setOpen(true)
        }}
        style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          minHeight: 40,
          paddingLeft: 6,
          paddingRight: space.md,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: activeId ? c.brand : c.line,
          backgroundColor: activeId ? c.brandSoft : hovered || pressed ? c.sunken : c.surface,
          alignSelf: 'flex-start',
        })}
      >
        <Avatar name={current?.isMe ? (current.name ?? 'You') : currentName} size={28} dependent={!!activeId} />
        <Text variant="caption" tone="muted">
          Viewing
        </Text>
        <Text variant="caption" style={{ fontWeight: '700' }}>
          {currentName}
        </Text>
        <Ionicons name="chevron-down" size={14} color={c.muted} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Close" onPress={() => setOpen(false)} style={{ flex: 1, backgroundColor: c.overlay, justifyContent: 'flex-end', alignItems: 'center' }}>
          <Pressable
            onPress={() => {}}
            role="menu"
            aria-label="Switch profile"
            style={{ width: '100%', maxWidth: 480, backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: space.xl, paddingBottom: insets.bottom + space.xl, gap: space.md, borderWidth: 1, borderColor: c.line }}
          >
            <Text variant="title" style={{ fontSize: 24, lineHeight: 30 }}>
              Whose profile?
            </Text>
            <Text tone="muted" variant="callout">
              You can open your own profile and the dependents you manage. Other adults' details stay private.
            </Text>
            <View style={{ gap: space.sm }}>
              {manageable.map((m) => {
                const on = (m.isMe && !activeId) || m.profileId === activeId
                return (
                  <Pressable
                    key={m.profileId}
                    role="menuitem"
                    aria-checked={on}
                    accessibilityLabel={`${label(m)}${on ? ', current' : ''}`}
                    onPress={() => void choose(m)}
                    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.md,
                      padding: space.md,
                      borderRadius: radius.md,
                      borderWidth: on ? 2 : 1,
                      borderColor: on ? c.ink : c.line,
                      backgroundColor: hovered ? c.sunken : c.surface,
                    })}
                  >
                    <Avatar name={m.name ?? 'You'} dependent={m.kind === 'dependent'} size={36} />
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyStrong">{label(m)}</Text>
                      <Text variant="caption" tone="muted">
                        {m.isMe ? 'Your own profile' : m.onboardingStep === 'done' ? 'Dependent you manage' : 'Dependent · not set up yet'}
                      </Text>
                    </View>
                    {on ? <Ionicons name="checkmark" size={20} color={c.ink} /> : null}
                  </Pressable>
                )
              })}
            </View>
            <Button
              label="Manage family"
              variant="ghost"
              icon="people-outline"
              onPress={() => {
                setOpen(false)
                router.push('/family')
              }}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  )
}

/** A slim reminder on other screens that you're looking at someone else's profile. */
export function ViewingBanner() {
  const { c } = useTheme()
  const { viewing, activeId, switchTo } = useProfile()
  if (!activeId || !viewing) return null
  const first = memberFirstName(viewing, 'a family member')
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: c.brandSoft }} accessibilityLiveRegion="polite">
      <Ionicons name="people-outline" size={16} color={c.brand} />
      <Text variant="caption" style={{ flex: 1 }}>
        You're viewing <Text variant="caption" style={{ fontWeight: '700' }}>{first}'s</Text> profile.
      </Text>
      <Button label="Back to me" size="sm" variant="ghost" onPress={() => void switchTo(null)} />
    </View>
  )
}
