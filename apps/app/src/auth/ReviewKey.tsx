import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Button, Field } from '../components/ui'
import { space } from '../theme/tokens'
import { AuthShell } from './AuthShell'
import type { InkShape } from './InkField'
import { useSession } from './session'

/**
 * Shown instead of "Check your inbox" for one address only: the demo account the App Store and Google Play reviewers
 * use, while the server has it switched on (apps/api/src/review.ts). They cannot open our email, so they type a key.
 */
export function ReviewKey({ email, onBack, aside, shape }: { email: string; onBack: () => void; aside?: ReactNode | 'facts'; shape?: InkShape }) {
  const session = useSession()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const enter = async () => {
    if (!key.trim()) return setError('Enter the key.')
    setBusy(true)
    setError(null)
    try {
      await session.signInWithKey?.(email, key)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.')
      setBusy(false)
    }
  }
  return (
    <AuthShell aside={aside} shape={shape} title="Open the demo account." lead="This address belongs to a demo account with made-up data. It opens with a key instead of an emailed link.">
      <Field
        label="Demo key"
        value={key}
        onChangeText={(v) => {
          setKey(v)
          if (error) setError(null)
        }}
        onSubmitEditing={() => void enter()}
        placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="go"
        maxLength={60}
        autoFocus
        error={error}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        <Button label="Sign in" size="lg" loading={busy} onPress={() => void enter()} />
        <Button label="Use a different email" variant="ghost" onPress={onBack} />
      </View>
    </AuthShell>
  )
}
