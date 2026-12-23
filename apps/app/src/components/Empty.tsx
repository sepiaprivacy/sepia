import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Sepia, type SepiaPose } from '../guide/Sepia'
import { space } from '../theme/tokens'
import { Text } from './Text'

/** A list with nothing in it yet: Sepia, and one sentence on what will be here. The same on every page. */
export function Empty({ pose, children }: { pose: SepiaPose; children: ReactNode }) {
  return (
    <View style={{ alignItems: 'flex-start', gap: space.md, paddingTop: space.lg }}>
      <Sepia pose={pose} size={96} />
      <Text tone="muted">{children}</Text>
    </View>
  )
}
