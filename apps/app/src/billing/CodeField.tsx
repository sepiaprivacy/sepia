import { forwardRef, useEffect, useState, type ComponentRef } from 'react'
import { View, type TextInput } from 'react-native'
import type { BillingStatus } from '@sepia/contracts'
import { memory } from '../auth/memory'
import { Button, Field } from '../components/ui'
import { haptics } from '../lib/haptics'
import { space } from '../theme/tokens'
import { useRedeemCode } from './useRedeemCode'

/** The field itself, for the sign-up form too, where there is no account to use the code for yet. */
export const CodeInput = forwardRef<ComponentRef<typeof TextInput>, { value: string; onChange: (v: string) => void; onSubmit?: () => void; error?: string | null; autoFocus?: boolean }>(function CodeInput({ value, onChange, onSubmit, error, autoFocus }, ref) {
  return (
    <Field
      ref={ref}
      label="Access code"
      value={value}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      placeholder="SEPIA-XXXXX-XXXXX-XXX"
      autoCapitalize="characters"
      autoComplete="off"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="done"
      maxLength={80}
      autoFocus={autoFocus}
      error={error}
    />
  )
})

/**
 * Enter an access code: on the plan step of setup, on Pricing and on Your plan. A code from a link, or one that did
 * not work at sign-up, is already filled in, with the reason beside it. Once there is a code in the field, using it is
 * the main thing to do; `onTyped` lets the screen make its own button step back.
 */
export const CodeField = forwardRef<ComponentRef<typeof TextInput>, { onUsed?: (s: BillingStatus) => void; onTyped?: (typed: boolean) => void }>(function CodeField({ onUsed, onTyped }, ref) {
  const redeem = useRedeemCode()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void memory.code().then((p) => {
      if (!p || p.use) return
      setCode((typed) => typed || p.code)
      setError(p.error ?? null)
    })
  }, [])
  const typed = !!code.trim()
  useEffect(() => onTyped?.(typed), [typed, onTyped])
  const use = async () => {
    if (busy) return
    if (!code.trim()) return setError('Enter your code.')
    setBusy(true)
    setError(null)
    try {
      const status = await redeem(code.trim())
      haptics.success()
      setCode('')
      onUsed?.(status)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The code could not be checked. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={{ gap: space.md, maxWidth: 420, width: '100%' }}>
      <CodeInput
        ref={ref}
        value={code}
        onChange={(v) => {
          setCode(v)
          if (error) setError(null)
        }}
        onSubmit={() => void use()}
        error={error}
      />
      <Button label="Use this code" variant={typed ? 'primary' : 'secondary'} loading={busy} onPress={() => void use()} style={{ alignSelf: 'flex-start' }} />
    </View>
  )
})
