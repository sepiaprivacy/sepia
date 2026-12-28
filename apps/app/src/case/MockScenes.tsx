import { Fragment } from 'react'
import { Platform } from 'react-native'
import { Text } from '../components/Text'
import { config, MOCK_SCENES, type MockScene } from '../lib/config'

const NAME: Record<MockScene, string> = { start: 'just started', question: 'one question', middle: 'in the middle', none: 'nothing found', gone: 'all gone', closed: 'closed sites', off: 'no agent' }

/** Mock only, and only where a scene was asked for: the ways the page can look, to switch between. A reload brings each up fresh. */
export function MockScenes() {
  if (!config.mock || !config.mockScenes || Platform.OS !== 'web') return null
  const now = config.mockCase ?? 'off'
  return (
    <Text variant="callout" tone="muted">
      Made-up data:{' '}
      {MOCK_SCENES.map((s, i) => (
        <Fragment key={s}>
          {i ? ', ' : ''}
          {s === now ? (
            NAME[s]
          ) : (
            <Text variant="callout" tone="muted" role="link" {...{ tabIndex: 0, href: `/people-search?demo=dashboard&case=${s}` }} style={{ textDecorationLine: 'underline' }}>
              {NAME[s]}
            </Text>
          )}
        </Fragment>
      ))}
    </Text>
  )
}
