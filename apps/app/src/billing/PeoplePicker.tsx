import { View } from 'react-native'
import { Text } from '../components/Text'
import { Button } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { MOST_PEOPLE, type SizeRow } from './offer'

/**
 * How many people the plan covers, as a small bill: the first person, the people added, and what a year of it costs. The
 * total stands there before anything is bought, and it is the store's own price wherever a store sells.
 */
export function PeoplePicker({ rows, people, onChange, disabled, now = 0 }: { rows: readonly SizeRow[]; people: number; onChange: (people: number) => void; disabled?: boolean; /** How many people the plan that was bought covers (0: none was). */ now?: number }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const at = Math.max(0, rows.findIndex((r) => r.people === people))
  const row = rows[at]
  if (!row) return null
  const [less, more] = [rows[at - 1], rows[at + 1]]
  const go = (to: SizeRow) => {
    haptics.select()
    onChange(to.people)
  }
  const others = row.people - 1
  const first = rows.find((r) => r.people === 1)
  const have = rows.find((r) => r.people === now)
  const size = (n: number) => (n === 1 ? '1 person' : `${n} people`)
  const line = (label: string, amount: string | null, strong = false) => (
    <View style={{ flexDirection: 'row', flexWrap: large ? 'wrap' : undefined, alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: strong ? c.lineStrong : c.line }}>
      <Text variant={strong ? 'bodyStrong' : 'callout'} tone={strong ? 'ink' : 'muted'} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      {amount ? <Text variant={strong ? 'bodyStrong' : 'callout'} style={{ fontVariant: ['tabular-nums'] }}>{amount}</Text> : null}
    </View>
  )
  return (
    <View style={{ gap: space.md }}>
      {/* The numbers below are a look ahead. Without this they read as the plan somebody has. */}
      {now && now !== row.people ? (
        <View style={{ gap: space.xs }}>
          <Text variant="callout">
            You have: {size(now)}{have ? `, ${have.total} a year` : ''}. You are looking at: {size(row.people)}.
          </Text>
          <Text variant="callout" tone="muted">
            Nothing changes until you confirm it where you bought the plan.
          </Text>
        </View>
      ) : null}
      <View role="group" aria-live="polite" accessibilityLabel={`${row.people === 1 ? 'One person' : `${row.people} people`}, ${row.total} a year`}>
        {line('First person', first?.total ?? null)}
        {others ? line(`${others === 1 ? '1 added person' : `${others} added people`}${others > 1 && row.each ? `, ${row.each} each` : ''}`, row.added) : null}
        {line(now === row.people ? 'Your total a year' : 'Total a year', row.total, true)}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        {more ? (
          <Button label={more.step ? `Add a person, ${more.step} a year` : 'Add a person'} size="sm" variant="secondary" disabled={disabled} onPress={() => go(more)} />
        ) : rows.length > 1 ? (
          <Text variant="caption" tone="muted" style={{ alignSelf: 'center' }}>
            {MOST_PEOPLE}
          </Text>
        ) : null}
        {less ? <Button label="One less" hint="Takes one added person off the plan" size="sm" variant="ghost" disabled={disabled} onPress={() => go(less)} /> : null}
      </View>
    </View>
  )
}
