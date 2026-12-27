import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Keyboard, Platform, View, type Pressable, type TextInput } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { AGREE_TO_SHARE, AI_SHARING } from '../lib/sharing'
import { space } from '../theme/tokens'
import { useReveal } from './KeyboardSafe'
import { DocumentText, Sheet, SignatureLine } from './Sheet'
import { Text } from './Text'
import { Checkbox } from './ui'

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Signing a document: the typed name, the tick, and what is still missing. The button that signs stays an ordinary
 * button: pressed too early it says what is missing and goes there, instead of standing grey without a word.
 */
export function useSignature(signer: string) {
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)
  const [tries, setTries] = useState(0)
  const tried = tries > 0
  const name = useRef<ComponentRef<typeof TextInput>>(null)
  const box = useRef<ComponentRef<typeof Pressable>>(null)
  const matches = !!signer && norm(typed) === norm(signer)
  return {
    signer,
    typed,
    setTyped,
    agree,
    setAgree,
    name,
    box,
    tries,
    nameProblem: signer && !matches && (tried || typed.length > 3) ? `Type it exactly as: ${signer}` : null,
    boxProblem: tried && !agree ? 'Tick the box to sign.' : null,
    /** Runs `sign` with the typed name when it matches and the box is ticked. */
    attempt(sign: (signedName: string) => void) {
      if (matches && agree) return sign(typed.trim())
      setTries((n) => n + 1)
      if (!matches) return name.current?.focus()
      // On a phone the box, and the words about it, are behind the keyboard.
      if (Platform.OS !== 'web') Keyboard.dismiss()
      box.current?.focus?.()
    },
    reset() {
      setTyped('')
      setAgree(false)
      setTries(0)
    },
  }
}

/** The document on its sheet with the signature line at its foot, and the sentence the person ticks under it. */
export function SignSheet({ text, signature: s, label, hint, error, children }: { text: string; signature: ReturnType<typeof useSignature>; /** What to type on the line. */ label: string; /** Under the line while nothing is wrong. */ hint?: string; error?: string | null; /** What ticking the box says. */ children: ReactNode }) {
  const { c } = useTheme()
  const reveal = useReveal()
  useEffect(() => {
    // On a phone the box is often below what is shown: go there, or the words beside it are said to nobody.
    if (!s.tries || !s.boxProblem || s.nameProblem) return
    // In a browser the buttons stand over the foot of a long page, and the words would be behind them.
    if (Platform.OS === 'web') {
      void (s.box.current as unknown as HTMLElement | null)?.scrollIntoView?.({ block: 'center' })
      return
    }
    const t = setTimeout(() => reveal?.(s.box.current), 350)
    return () => clearTimeout(t)
    // Each press of the button, not each change of the form.
  }, [s.tries])
  const problem = s.nameProblem ?? error
  return (
    <View style={{ gap: space.lg }}>
      <Sheet>
        <View style={{ padding: space.xl }} accessibilityLabel="Authorization text">
          <DocumentText text={text} />
        </View>
        <View style={{ paddingHorizontal: space.xl, paddingTop: space.lg, paddingBottom: space.xl, gap: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
          <Text variant="micro" tone="muted">
            {label}
          </Text>
          <SignatureLine ref={s.name} label={label} value={s.typed} onChangeText={s.setTyped} placeholder={s.signer} autoCapitalize="words" autoCorrect={false} autoComplete="name" invalid={!!problem} />
          {problem || hint ? (
            <Text variant="caption" tone={problem ? 'danger' : 'muted'} role={problem ? 'alert' : undefined}>
              {problem ?? hint}
            </Text>
          ) : null}
        </View>
      </Sheet>
      <Text variant="callout" tone="muted">
        {AI_SHARING}
      </Text>
      <View style={{ gap: space.xs }}>
        <Checkbox ref={s.box} checked={s.agree} onChange={s.setAgree}>
          <Text variant="callout">
            {children} {AGREE_TO_SHARE}
          </Text>
        </Checkbox>
        {s.boxProblem ? (
          <Text variant="caption" tone="danger" role="alert" style={{ paddingLeft: 22 + space.md }}>
            {s.boxProblem}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
