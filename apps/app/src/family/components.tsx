import { View } from 'react-native'
import type { HouseholdMember, HouseholdRole } from '@sepia/contracts'
import { Text } from '../components/Text'
import { nf } from '../lib/format'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

export const ROLE_LABEL: Record<HouseholdRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' }

/** "Removed 131, waiting 74, needs you 2" (totals are all anyone sees of another adult). "Removed" is what brokers say they deleted or opted out; "no record found" is not in it. */
export function TotalsLine({ totals, who }: { totals: NonNullable<HouseholdMember['totals']>; /** Who answers the open cards: you, for yourself and for everyone you manage. */ who: 'you' | 'them' }) {
  const { c } = useTheme()
  if (!totals.contacted) {
    return (
      <Text variant="caption" tone="muted">
        No letters sent yet
      </Text>
    )
  }
  const items: [number, string][] = [
    [totals.removed, 'removed'],
    [totals.waiting, 'waiting'],
    [totals.contacted, 'contacted'],
    ...(totals.needsYou ? ([[totals.needsYou, `needs ${who}`]] as [number, string][]) : []),
  ]
  return (
    <View style={{ gap: space.sm }}>
      <View role="img" style={{ height: 6, borderRadius: 2, backgroundColor: c.sunken2, overflow: 'hidden', flexDirection: 'row', gap: 2 }} accessibilityLabel={`${totals.removed} of ${totals.contacted} brokers say they deleted the data or opted out`}>
        <View style={{ flex: totals.removed, backgroundColor: c.group.removed }} />
        <View style={{ flex: totals.waiting, backgroundColor: c.group.waiting }} />
        <View style={{ flex: Math.max(0, totals.contacted - totals.removed - totals.waiting) }} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: 2 }}>
        {items.map(([n, l]) => (
          <Text key={l} variant="micro" tone="muted">
            {l} <Text variant="micro">{nf(n)}</Text>
          </Text>
        ))}
      </View>
    </View>
  )
}

/** One member: the name, and what they are to the household in mono under it. */
export function MemberIdentity({ m }: { m: HouseholdMember }) {
  const { large } = useLayout()
  const invited = m.status === 'invited'
  // A plain member is not shown other people's legal names: they see who is in the household by role.
  const name = m.isMe ? `${m.name ?? 'You'} (you)` : invited ? (m.inviteEmail ?? 'Pending invite') : (m.name ?? (m.kind === 'dependent' ? 'A dependent' : m.role === 'owner' ? 'The household owner' : 'A household member'))
  const what = [m.kind === 'dependent' ? 'Dependent' : 'Adult', m.kind === 'adult' && ROLE_LABEL[m.role], invited ? 'Invited' : m.covered === false ? 'No place on the plan' : m.onboardingStep && m.onboardingStep !== 'done' ? 'Setting up' : null].filter(Boolean)
  return (
    <View style={{ gap: 2, flexGrow: 1, flexShrink: 1, flexBasis: large ? '100%' : 180 }}>
      <Text variant="bodyStrong" numberOfLines={large ? undefined : 1}>
        {name}
      </Text>
      <Text variant="micro" tone="muted">
        {what.join(' · ')}
      </Text>
    </View>
  )
}
