import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../components/Text'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'

/** A choice with a line of its own, and what it means under it. */
export function Radio<T extends string>({ label, value, options, onChange, again }: { label: string; value: T | null; options: { id: T; label: string; detail?: ReactNode }[]; onChange: (v: T) => void; /** Choosing the one that is on does something too. */ again?: boolean }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  return (
    <View role="radiogroup" accessibilityLabel={label} style={{ marginVertical: -6 }}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <Pressable
            key={o.id}
            role="radio"
            aria-checked={on}
            accessibilityState={{ checked: on }}
            accessibilityLabel={typeof o.detail === 'string' ? `${o.label}. ${o.detail}` : o.label}
            onPress={() => {
              if (on && !again) return
              haptics.select()
              onChange(o.id)
            }}
            style={{ flexDirection: 'row', gap: 14, paddingVertical: 11 }}
          >
            {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
              <>
                <View style={{ width: 20, height: 20, marginTop: 2 + 11 * (scale - 1), borderRadius: 10, borderWidth: 1.5, borderColor: on || pressed || hovered ? c.ink : c.muted, alignItems: 'center', justifyContent: 'center' }}>{on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.ink }} /> : null}</View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text variant="item" style={{ fontWeight: o.detail || on ? '500' : '400' }}>
                    {o.label}
                  </Text>
                  {typeof o.detail === 'string' ? (
                    <Text variant="small" tone="muted">
                      {o.detail}
                    </Text>
                  ) : (
                    o.detail
                  )}
                </View>
              </>
            )}
          </Pressable>
        )
      })}
    </View>
  )
}
