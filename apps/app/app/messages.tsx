import { router } from 'expo-router'
import { useProgress } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Screen } from '../src/components/Screen'
import { ErrorState } from '../src/components/ui'
import { Statement, Statements } from '../src/frame/Statement'
import { config } from '../src/lib/config'
import { Day } from '../src/lib/say'

/** Every message we wrote to this login, kept in full: also those that were not emailed, which makes "only what needs me" and discreet emails complete. */
export default function Messages() {
  const gate = useAuthGate()
  const q = useProgress(!gate)
  if (gate) return gate
  const all = q.data?.updates ?? []
  return (
    <Screen deep title={q.isPending ? 'One moment.' : all.length ? 'Every message we wrote you.' : 'We have not written to you yet.'} lead={config.mode === 'self' ? 'You run Sepia yourself, so it emails you nothing.' : 'In full, also the ones we did not email.'} onRefresh={() => q.refetch()}>
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      <Statements>
        {all.map((u) => (
          <Statement key={u.id} id={u.id} title={u.headline.filter(Boolean).join(' ') || u.subject} detail={`${Day(u.at)}.${u.emailed || config.mode === 'self' ? '' : ' Not emailed.'}`} onPress={() => router.push(`/update/${u.id}`)} />
        ))}
      </Statements>
    </Screen>
  )
}
