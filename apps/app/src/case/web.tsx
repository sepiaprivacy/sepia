import { useMutation } from '@tanstack/react-query'
import type { InformationView } from '@sepia/contracts'
import { api, useRefresh } from '../api'
import { Row, Rows, Section, Toggle } from '../components/ui'
import { Wrong } from '../frame/Answered'
import { webWords } from '../lib/case'
import { haptics } from '../lib/haptics'
import { listed } from '../lib/say'

/** The switch for search engines. They are asked too until the person turns it off. Saved with the press: a no has to hold at once. */
export function Engines({ engines, name }: { engines: NonNullable<InformationView['engines']>; name: string | null }) {
  const refresh = useRefresh()
  const save = useMutation({
    mutationFn: (on: boolean) => api.saveSearchHints({ webSearch: on }),
    onSuccess: async () => {
      haptics.success()
      // Waited for: until the page has the new answer, the old one would show again for a moment.
      await refresh()
    },
  })
  const on = save.isPending ? save.variables : engines.on
  return (
    <Section title="Search engines">
      <Rows>
        <Row label={`Search ${listed(engines.names)} too`} detail={`${on ? 'On' : 'Off'}. ${webWords({ engines: engines.names }, name).text}`} trailing={<Toggle value={on} disabled={save.isPending} onChange={(v) => save.mutate(v)} label={on ? 'Stop asking search engines' : 'Ask search engines too'} />} />
      </Rows>
      <Wrong error={save.error} otherwise="Could not save your answer." />
    </Section>
  )
}
