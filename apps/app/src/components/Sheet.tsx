import { forwardRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Platform, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native'
import { NATIVE } from '../lib/platform'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { faceOf, familyFor, radius, space } from '../theme/tokens'
import { fullLines, Text } from './Text'
import { Input } from './Input'

/**
 * One sheet of paper: a letter, a reply, an authorization. Brand paper with a hairline edge, as on the site
 * (components/Sheet.astro, WaitlistForm.astro), never inside another box. `padded` for text set straight on it.
 */
export function Sheet({ children, style, label, padded }: { children: ReactNode; style?: StyleProp<ViewStyle>; label?: string; padded?: boolean }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  return (
    <View accessibilityLabel={label} style={[{ backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: radius.md, overflow: 'hidden' }, padded && { padding: wide ? space.xl : space.lg + space.xs }, style]}>
      {children}
    </View>
  )
}

/** The head of a letter: From, To, Subject, in Geist Mono like the email it is. A request reference is set in sepia. */
export function SheetHead({ rows }: { rows: readonly (readonly [string, string])[] }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <View style={{ paddingHorizontal: space.lg + space.xs, paddingVertical: space.lg, gap: large ? space.md : space.xs, borderBottomWidth: 1, borderBottomColor: c.line, borderStyle: NATIVE ? 'solid' : 'dashed' }}>
      {rows.map(([k, v]) => {
        const ref = v.match(/^(.*)(\[req-[0-9a-f]+\])$/)
        return (
          <View key={k} style={{ flexDirection: large ? 'column' : 'row', gap: large ? 0 : space.sm }}>
            <Text variant="small" tone="faint" style={large ? undefined : { width: 64, lineHeight: 18 }}>
              {k}
            </Text>
            <Text variant="mono" style={[{ flex: large ? undefined : 1, fontSize: 12, lineHeight: 18 }, fullLines]} selectable>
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
      <Text variant="mono" selectable style={[{ fontSize: 12.5, lineHeight: 20 }, fullLines]}>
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
  const { scale } = useLayout()
  const [first = '', ...rest] = text.split('\n')
  const titled = first.length > 0 && first === first.toUpperCase()
  const blocks = (titled ? rest.join('\n') : text).split(/\n{2,}/).map((b) => b.replace(/^\n+/, '')).filter(Boolean)
  return (
    <View style={{ gap: space.lg }}>
      {titled ? (
        // Its title is stored in capitals. Drawn as a heading, the word is the same.
        <Text variant="heading" role={undefined} selectable>
          {`${first.charAt(0)}${first.slice(1).toLowerCase()}`}
        </Text>
      ) : null}
      {blocks.map((block, i) => (
        <View key={i} style={{ gap: space.sm }}>
          {block.split('\n').map((line, j) => {
            const item = line.match(/^(\d+\.|•)\s(.*)$/)
            return item ? (
              <View key={j} style={{ flexDirection: 'row' }}>
                <Text variant="small" tone="faint" style={{ width: 24 * scale, fontVariant: ['tabular-nums'] }}>
                  {item[1]}
                </Text>
                <Text variant="small" selectable style={{ flex: 1 }}>
                  {item[2]}
                </Text>
              </View>
            ) : (
              <Text key={j} variant="small" selectable>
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
  const { large } = useLayout()
  const [focused, setFocused] = useState(false)
  return (
    <View style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'stretch' : 'center', gap: large ? 0 : space.md }}>
      <Text style={{ fontSize: 20, lineHeight: 26, letterSpacing: -0.3 }} aria-hidden>
        Signed,
      </Text>
      <Input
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
          { flex: large ? undefined : 1, minWidth: 0, ...(large ? { minHeight: 48 } : { height: 48 }), padding: 0, fontFamily: faceOf(familyFor(400), !NATIVE), fontSize: 20, letterSpacing: -0.3, color: c.ink, borderBottomWidth: focused ? 2 : 1, borderBottomColor: invalid ? c.danger : focused ? c.brand : c.ink },
          Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
          style,
        ]}
        {...rest}
      />
    </View>
  )
})
