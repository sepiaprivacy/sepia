import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Text } from '../components/Text'
import { Avatar, Button, Card, SectionTitle } from '../components/ui'
import { nf, pct } from '../lib/format'
import { useProfile } from '../profile/ProfileProvider'
import { useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** Home's entry to the household: everyone at a glance (totals only), and a way in. Hidden outside a household. */
export function FamilyCard() {
  const { c } = useTheme()
  const { household } = useProfile()
  if (!household) return null
  const people = household.members.filter((m) => m.status === 'active')
  const pending = household.members.length - people.length
  return (
    <View>
      <SectionTitle title={household.name} note={`${people.length} protected${pending ? ` · ${pending} invite${pending === 1 ? '' : 's'} pending` : ''}`} right={<Button label="Manage" size="sm" variant="ghost" onPress={() => router.push('/family')} />} />
      <Card padded={false}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {people.map((m) => {
            const t = m.totals
            const share = t ? pct(t.removed, t.contacted) : null
            return (
              <Pressable
                key={m.profileId}
                role="link"
                accessibilityLabel={`${m.isMe ? 'You' : (m.name ?? 'Member')}${t ? `, ${t.removed} of ${t.contacted} removed` : ''}. Open family`}
                onPress={() => router.push('/family')}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexGrow: 1, flexBasis: 200, padding: space.lg, flexDirection: 'row', gap: space.md, alignItems: 'center', backgroundColor: hovered ? c.sunken : 'transparent' })}
              >
                <Avatar name={m.name ?? '?'} dependent={m.kind === 'dependent'} size={36} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {m.isMe ? 'You' : (m.name ?? 'Setting up')}
                  </Text>
                  <Text variant="caption" tone="muted">
                    {t && t.contacted ? `${nf(t.removed)} removed · ${share}%` : m.onboardingStep && m.onboardingStep !== 'done' ? 'Setting up' : t ? 'Starting soon' : 'Private'}
                  </Text>
                </View>
                {t && t.needsYou && m.canManage ? <Ionicons name="alert-circle" size={18} color={c.group.needs_you} accessibilityLabel={`${t.needsYou} need attention`} /> : null}
              </Pressable>
            )
          })}
        </View>
      </Card>
    </View>
  )
}
