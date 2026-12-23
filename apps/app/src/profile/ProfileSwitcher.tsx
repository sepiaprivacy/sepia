import { useState } from 'react'
import { Modal, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HouseholdMember } from '@sepia/contracts'
import { Text } from '../components/Text'
import { ArrowLink, Button, Row } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { memberFirstName, useProfile } from './ProfileProvider'

const label = (m: HouseholdMember) => (m.isMe ? 'You' : (m.name ?? 'Family member'))

/**
 * "Viewing Maya": a compact switcher for people who manage dependents. Choosing a profile sets the active profile
 * (the X-Sepia-Profile header on every customer call) and reloads what's on screen. Hidden when there is no one else
 * you can open.
 */
export function ProfileSwitcher() {
  const { c } = useTheme()
  const { wide } = useLayout()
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
        aria-haspopup="dialog"
        onPress={() => {
          haptics.tap()
          setOpen(true)
        }}
        style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: radius.sm,
          backgroundColor: hovered || pressed ? c.sunken2 : c.sunken,
          alignSelf: 'flex-start',
        })}
      >
        <Text variant="micro" tone="muted">
          Viewing
        </Text>
        <Text variant="micro">{currentName}</Text>
        <Text variant="micro" tone="muted" aria-hidden>
          ↓
        </Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Close" onPress={() => setOpen(false)} style={{ flex: 1, backgroundColor: c.overlay, justifyContent: wide ? 'center' : 'flex-end', alignItems: 'center' }}>
          <Pressable
            onPress={() => {}}
            role="dialog"
            aria-modal
            accessibilityViewIsModal
            aria-label="Switch profile"
            style={{ width: '100%', maxWidth: 480, backgroundColor: c.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderBottomLeftRadius: wide ? radius.lg : 0, borderBottomRightRadius: wide ? radius.lg : 0, padding: space.xl, paddingBottom: insets.bottom + space.xl, gap: space.md, borderWidth: 1, borderColor: c.line }}
          >
            <Text variant="title" style={{ fontSize: 24, lineHeight: 30 }}>
              Whose profile?
            </Text>
            <Text tone="muted" variant="callout">
              You can open your own profile and the dependents you manage. Other adults' details stay private.
            </Text>
            <View style={{ borderTopWidth: 1, borderTopColor: c.line }}>
              {manageable.map((m) => {
                const on = (m.isMe && !activeId) || m.profileId === activeId
                return (
                  <Row
                    key={m.profileId}
                    role="button"
                    label={label(m)}
                    detail={m.isMe ? 'Your own profile' : m.onboardingStep === 'done' ? 'Dependent you manage' : 'Dependent · not set up yet'}
                    trailing={
                      on ? (
                        <Text variant="micro" tone="muted" style={{ lineHeight: 24 }}>
                          Viewing
                        </Text>
                      ) : undefined
                    }
                    accessibilityLabel={`${label(m)}${on ? ', current' : ''}`}
                    onPress={() => void choose(m)}
                  />
                )
              })}
            </View>
            <ArrowLink
              label="Manage family"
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
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingLeft: space.lg, borderRadius: radius.sm, backgroundColor: c.sunken }} accessibilityLiveRegion="polite">
      <Text variant="callout" style={{ flex: 1 }}>
        You are viewing {first}'s profile.
      </Text>
      <Button label="Back to me" size="sm" variant="ghost" onPress={() => void switchTo(null)} />
    </View>
  )
}
