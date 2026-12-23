import { View } from 'react-native'
import type { HouseholdMember, HouseholdRole } from '@sepia/contracts'
import { Text } from '../components/Text'
import { Avatar, Badge } from '../components/ui'
import { nf } from '../lib/format'
import { useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

export const ROLE_LABEL: Record<HouseholdRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' }

/** "131 removed · 74 waiting · 2 need you" (totals are all anyone sees of another adult). "Removed" is what brokers say they deleted or opted out; "no record found" is not in it. */
export function TotalsLine({ totals, who }: { totals: NonNullable<HouseholdMember['totals']>; /** Who answers the open cards: you, for yourself and for everyone you manage. */ who: 'you' | 'them' }) {
  const { c } = useTheme()
  if (!totals.contacted) {
    return (
      <Text variant="caption" tone="muted">
        No letters sent yet
      </Text>
    )
  }
  const items: [number, string, string?][] = [
    [totals.removed, 'removed', c.group.removed],
    [totals.waiting, 'waiting'],
    [totals.contacted, 'contacted'],
  ]
  return (
    <View style={{ gap: 6 }}>
      <View style={{ height: 6, borderRadius: 6, backgroundColor: c.sunken, overflow: 'hidden', flexDirection: 'row' }} accessibilityLabel={`${totals.removed} of ${totals.contacted} brokers say they deleted the data or opted out`}>
        <View style={{ flex: totals.removed, backgroundColor: c.group.removed }} />
        <View style={{ flex: totals.waiting, backgroundColor: c.group.waiting, opacity: 0.55 }} />
        <View style={{ flex: Math.max(0, totals.contacted - totals.removed - totals.waiting) }} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.md, rowGap: 2 }}>
        {items.map(([n, l, color]) => (
          <Text key={l} variant="caption" tone="muted">
            <Text variant="caption" color={color} style={{ fontWeight: '700' }}>
              {nf(n)}
            </Text>{' '}
            {l}
          </Text>
        ))}
        {totals.needsYou ? (
          <Text variant="caption" tone="warn" style={{ fontWeight: '600' }}>
            {totals.needsYou} need{totals.needsYou === 1 ? 's' : ''} {who === 'you' ? 'you' : 'them'}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

/** Avatar, name and the role/kind/status badges for one member. */
export function MemberIdentity({ m }: { m: HouseholdMember }) {
  const invited = m.status === 'invited'
  // A plain member is not shown other people's legal names: they see who is in the household by role.
  const name = m.isMe ? `${m.name ?? 'You'} (you)` : invited ? (m.inviteEmail ?? 'Pending invite') : (m.name ?? (m.kind === 'dependent' ? 'A dependent' : m.role === 'owner' ? 'The household owner' : 'A household member'))
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: 230 }}>
      <Avatar name={invited ? (m.inviteEmail ?? '?') : (m.name ?? '?')} dependent={m.kind === 'dependent'} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {name}
        </Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <Badge label={m.kind === 'dependent' ? 'Dependent' : 'Adult'} tone={m.kind === 'dependent' ? 'brand' : 'neutral'} />
          {m.kind === 'adult' ? <Badge label={ROLE_LABEL[m.role]} /> : null}
          {invited ? <Badge label="Invited" tone="warn" /> : m.onboardingStep && m.onboardingStep !== 'done' ? <Badge label="Setting up" tone="warn" /> : null}
        </View>
      </View>
    </View>
  )
}
