import { View } from 'react-native'
import { useMutation } from '@tanstack/react-query'
import { api } from '../api'
import { Text } from '../components/Text'
import { Button } from '../components/ui'
import { haptics } from '../lib/haptics'
import { Wrong } from './Answered'

/** A report as one file to keep: a page that opens anywhere, with the letters, the pictures and their fingerprints in it. */
export function SaveFile({ kind, id }: { kind: 'search' | 'request' | 'page'; id: string }) {
  const save = useMutation({ mutationFn: () => api.reportFile(kind, id), onSuccess: () => haptics.success() })
  return (
    <View style={{ gap: 8 }}>
      <Button label="Save the file" variant="secondary" loading={save.isPending} onPress={() => save.mutate()} style={{ alignSelf: 'flex-start' }} />
      <Wrong error={save.error} otherwise="The file could not be made. Try again." />
      {save.data?.via === 'download' ? (
        <Text variant="small" tone="muted" accessibilityLiveRegion="polite" aria-live="polite">
          {`Saved as ${save.data.filename}. It opens in any browser, and prints.`}
        </Text>
      ) : null}
    </View>
  )
}
