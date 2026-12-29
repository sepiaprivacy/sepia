import { View } from 'react-native'
import type { HouseholdMember, HouseholdRole } from '@sepia/contracts'
import { Text } from '../components/Text'
import { nf } from '../lib/format'
import { useLayout } from '../theme/ThemeProvider'

export const ROLE_LABEL: Record<HouseholdRole, string> = { owner: 'Holds the plan', admin: 'Can add people', member: 'Member' }

/** All that anyone sees of another adult, in a sentence. What companies say they deleted or opted out; "no record found" is not in it. */
export function TotalsLine({ totals, who }: { totals: NonNullable<HouseholdMember['totals']>; /** Who answers the open cards: you, for yourself and for everyone you manage. */ who: 'you' | 'them' }) {
  if (!totals.contacted) {
    return (
      <Text variant="small" tone="muted">
        No letters sent yet
      </Text>
    )
  }
  return (
    <Text variant="small" tone="muted">
      {`${nf(totals.contacted)} ${totals.contacted === 1 ? 'company' : 'companies'} written to: ${nf(totals.removed)} say they deleted or opted out${totals.waiting ? `, ${nf(totals.waiting)} still open` : ''}.${totals.needsYou ? ` ${nf(totals.needsYou)} ${totals.needsYou === 1 ? 'question waits' : 'questions wait'} for ${who}.` : ''}`}
    </Text>
  )
}

/** One member: the name, and how they are on the plan under it. */
export function MemberIdentity({ m }: { m: HouseholdMember }) {
  const { large } = useLayout()
  const invited = m.status === 'invited'
  // A plain member is not shown other people's legal names: they see who is on the plan by role.
  const name = m.isMe ? `${m.name ?? 'You'} (you)` : invited ? (m.inviteEmail ?? 'Pending invite') : (m.name ?? (m.kind === 'dependent' ? 'Somebody you look after' : m.role === 'owner' ? 'Holds the plan' : 'On the plan'))
  const what = [m.kind === 'dependent' ? 'You look after them' : m.role === 'member' ? 'Has a sign-in of their own' : ROLE_LABEL[m.role], invited ? 'Invited' : m.covered === false ? 'No place on the plan' : m.onboardingStep && m.onboardingStep !== 'done' ? 'Setting up' : null].filter(Boolean)
  return (
    <View style={{ gap: 2, flexGrow: 1, flexShrink: 1, flexBasis: large ? '100%' : 180 }}>
      <Text variant="bodyStrong" numberOfLines={large ? undefined : 1}>
        {name}
      </Text>
      <Text variant="small" tone="muted">
        {what.join('. ')}
      </Text>
    </View>
  )
}
