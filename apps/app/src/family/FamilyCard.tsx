import { router } from 'expo-router'
import { ArrowLink, Row, Rows, Section } from '../components/ui'
import { nf, pct } from '../lib/format'
import { householdLine } from '../lib/words'
import { useProfile } from '../profile/ProfileProvider'

/** Home's entry to the household: everyone at a glance (totals only), and a way in. Hidden outside a household. */
export function FamilyCard() {
  const { household } = useProfile()
  if (!household) return null
  const people = household.members.filter((m) => m.status === 'active')
  return (
    <Section title={household.name} note={householdLine(household.members)} right={<ArrowLink label="Manage" accessibilityLabel="Manage people" onPress={() => router.push('/people')} />}>
      <Rows>
        {people.map((m, i) => {
          const t = m.totals
          const state = m.covered === false ? 'No place' : t && t.contacted ? `${nf(t.removed)} removed · ${pct(t.removed, t.contacted)}%` : m.onboardingStep && m.onboardingStep !== 'done' ? 'Setting up' : t ? 'Starting soon' : 'Private'
          return (
            <Row
              key={m.profileId}
              label={m.isMe ? 'You' : (m.name ?? 'Setting up')}
              detail={t && t.needsYou && m.canManage ? `${t.needsYou} ${t.needsYou === 1 ? 'needs' : 'need'} you` : undefined}
              value={state}
              accessibilityLabel={`${m.isMe ? 'You' : (m.name ?? 'Member')}${t ? `, ${t.removed} of ${t.contacted} removed` : ''}. Open people`}
              onPress={() => router.push('/people')}
              last={i === people.length - 1}
            />
          )
        })}
      </Rows>
    </Section>
  )
}
