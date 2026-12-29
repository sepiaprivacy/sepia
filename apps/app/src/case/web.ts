import { useMutation } from '@tanstack/react-query'
import { api, useRefresh } from '../api'
import { haptics } from '../lib/haptics'

/** The person's own yes or no to search engines. It is saved with the press: a no has to hold at once. */
export function useWebAnswer(onDone?: (yes: boolean) => void) {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (yes: boolean) => api.saveSearchHints({ webSearch: yes }),
    onSuccess: async (_r, yes) => {
      haptics.success()
      // Waited for: until the report has the new answer, the old one would show again for a moment.
      await refresh()
      onDone?.(yes)
    },
  })
}
