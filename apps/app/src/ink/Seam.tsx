import { memo, useMemo } from 'react'
import { View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { useTheme } from '../theme/ThemeProvider'
import { seamHeight, seamPaths } from './edge'

/** The edge of the ink over the page (edge.ts). Decoration, laid over the foot of the ink. */
export const Seam = memo(function Seam({ width, flat, seed, right }: { width: number; flat?: boolean; seed?: number; right?: boolean }) {
  const { c } = useTheme()
  const { page, marks } = useMemo(() => seamPaths(width, { flat, seed, right }), [width, flat, seed, right])
  const height = seamHeight(flat)
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: 0, right: 0, bottom: -1, height, overflow: 'hidden', pointerEvents: 'none' }}>
      <Svg width={width} height={height}>
        <Path d={page} fill={c.bg} />
        <Path d={marks} fill={c.ink} />
      </Svg>
    </View>
  )
})
