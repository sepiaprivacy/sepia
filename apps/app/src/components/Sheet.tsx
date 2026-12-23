import { forwardRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Platform, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { familyFor, radius, space, type Palette } from '../theme/tokens'
import { Text } from './Text'

/** The lighter paper letters and documents are printed on, as on the site (components/Sheet.astro, WaitlistForm.astro). */
export const sheetColor = (c: Palette) => (c.scheme === 'dark' ? c.surface : '#F7F5F0')

/** One sheet of paper: a letter, an authorization. Flat, a hairline around it, never inside another box. */
export function Sheet({ children, style, label }: { children: ReactNode; style?: StyleProp<ViewStyle>; label?: string }) {
  const { c } = useTheme()
  return (
    <View accessibilityLabel={label} style={[{ backgroundColor: sheetColor(c), borderWidth: 1, borderColor: c.line, borderRadius: radius.md, overflow: 'hidden' }, style]}>
      {children}
    </View>
  )
}

/** The head of a letter: From, To, Subject, in Geist Mono like the email it is. A request reference is set in sepia. */
export function SheetHead({ rows }: { rows: readonly (readonly [string, string])[] }) {
  const { c } = useTheme()
  return (
    <View style={{ paddingHorizontal: space.lg + space.xs, paddingVertical: space.lg, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line, borderStyle: 'dashed' }}>
      {rows.map(([k, v]) => {
        const ref = v.match(/^(.*)(\[req-[0-9a-f]+\])$/)
        return (
          <View key={k} style={{ flexDirection: 'row', gap: space.sm }}>
            <Text variant="micro" tone="faint" style={{ width: 64, lineHeight: 18 }}>
              {k}
            </Text>
            <Text variant="mono" style={{ flex: 1, fontSize: 12, lineHeight: 18 }} selectable>
              {ref ? ref[1] : v}
              {ref ? (
                <Text variant="mono" tone="brand" style={[{ fontSize: 12, lineHeight: 18 }, Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as object) : null]}>
                  {ref[2]}
                </Text>
              ) : null}
            </Text>
          </View>
        )
      })}
    </View>
  )
}

/** The body of a letter, exactly as it is sent. */
export function SheetBody({ children }: { children: string }) {
  return (
    <View style={{ paddingHorizontal: space.lg + space.xs, paddingVertical: space.lg }}>
      <Text variant="mono" selectable style={{ fontSize: 12.5, lineHeight: 20 }}>
        {children}
      </Text>
    </View>
  )
}

/**
 * A legal text, word for word, set to be read: its first line as a label, paragraphs apart, numbered and bulleted
 * lines hanging. Only the setting changes, never a character of the text.
 */
export function DocumentText({ text }: { text: string }) {
  const [first = '', ...rest] = text.split('\n')
  const titled = first.length > 0 && first === first.toUpperCase()
  const blocks = (titled ? rest.join('\n') : text).split(/\n{2,}/).map((b) => b.replace(/^\n+/, '')).filter(Boolean)
  return (
    <View style={{ gap: space.lg }}>
      {titled ? (
        <Text variant="micro" tone="muted" selectable>
          {first}
        </Text>
      ) : null}
      {blocks.map((block, i) => (
        <View key={i} style={{ gap: space.sm }}>
          {block.split('\n').map((line, j) => {
            const item = line.match(/^(\d+\.|•)\s(.*)$/)
            return item ? (
              <View key={j} style={{ flexDirection: 'row' }}>
                <Text variant="callout" tone="faint" style={{ width: 24, fontVariant: ['tabular-nums'] }}>
                  {item[1]}
                </Text>
                <Text variant="callout" selectable style={{ flex: 1 }}>
                  {item[2]}
                </Text>
              </View>
            ) : (
              <Text key={j} variant="callout" selectable>
                {line}
              </Text>
            )
          })}
        </View>
      ))}
    </View>
  )
}

/** The one blank in a letter: "Signed," and a ruled line to write on. */
export const SignatureLine = forwardRef<ComponentRef<typeof TextInput>, TextInputProps & { label: string; invalid?: boolean }>(function SignatureLine({ label, invalid, style, onFocus, onBlur, ...rest }, ref) {
  const { c } = useTheme()
  const [focused, setFocused] = useState(false)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
      <Text style={{ fontSize: 20, lineHeight: 26, letterSpacing: -0.3 }} aria-hidden>
        Signed,
      </Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        aria-invalid={!!invalid}
        placeholderTextColor={c.faint}
        selectionColor={c.brand}
        onFocus={(e) => {
          setFocused(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          onBlur?.(e)
        }}
        style={[
          { flex: 1, minWidth: 0, height: 48, padding: 0, fontFamily: familyFor(400), fontSize: 20, letterSpacing: -0.3, color: c.ink, borderBottomWidth: focused ? 2 : 1, borderBottomColor: focused ? c.brand : c.ink },
          Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
          style,
        ]}
        {...rest}
      />
    </View>
  )
})
