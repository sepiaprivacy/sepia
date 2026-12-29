import { View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AsksView } from '@sepia/contracts'
import { api, queryKeys } from '../api'
import { Text } from '../components/Text'
import { Actions, Link } from '../components/ui'
import { Wrong } from '../frame/Answered'

/** What followed from an answer. `put`: the question was put away for a month, and can be taken back, or put away for good. */
export type After = string | { said: string; put: string; ever?: boolean }

/** In the place of the question that was just answered or put away. */
export function AfterSaid({ after, onBack, onEver }: { after: After; /** The question stands there again. */ onBack: () => void; onEver?: () => void }) {
  const qc = useQueryClient()
  const put = typeof after === 'string' ? null : after
  const done = (next: AsksView) => qc.setQueryData<AsksView>(queryKeys.asks, next)
  const back = useMutation({ mutationFn: () => api.recallAsk(put!.put), onSuccess: (next) => (done(next), onBack()) })
  const ever = useMutation({ mutationFn: () => api.putAwayAsk({ key: put!.put, for: 'ever' }), onSuccess: (next) => (done(next), onEver?.()) })
  return (
    <View>
      <Text accessibilityLiveRegion="polite" aria-live="polite">
        {put ? (ever.isSuccess ? 'We do not ask this again.' : put.said) : (after as string)}
      </Text>
      {put ? (
        <Actions>
          <Link role="button" label="Undo" says="Undo. The question comes back" busy={back.isPending} onPress={() => back.mutate()} />
          {ever.isSuccess || put.ever === false ? null : <Link role="button" quiet label="Do not ask again" busy={ever.isPending} onPress={() => ever.mutate()} />}
        </Actions>
      ) : null}
      <Wrong error={back.error ?? ever.error} />
    </View>
  )
}
