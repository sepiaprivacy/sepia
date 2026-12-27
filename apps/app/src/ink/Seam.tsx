import { memo, useMemo } from 'react'
import { View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { useTheme } from '../theme/ThemeProvider'
import { MONO } from './glyphs'
import { glyphRings } from './outline'
import { hash, noise } from './records'

// Where ink gives way to paper: the site's seam (apps/site/src/scripts/edge.ts), standing still. The page's own colour
// comes up into the ink in cells, and the last of the ink is left behind as characters, dense ones first.

const CELL = 7
/** How deep it cuts, in cells: `deep` under a picture, `flat` under the strip that is left while somebody types. */
const DEPTH = { deep: 11, flat: 5 } as const
export const SEAM = CELL * DEPTH.deep
const RAMP = '·:;-=+*x%#@'

export function seamPaths(width: number, ROWS: number = DEPTH.deep): { page: string; marks: string } {
  let page = ''
  let marks = ''
  for (let c = 0; c < Math.ceil(width / CELL); c++) {
    for (let r = 0; r < ROWS; r++) {
      const warp = (noise(c * 0.085 + 93.5, r * 0.11) - 0.5) * ROWS * 1.35 + (noise(c * 0.34, r * 0.34) - 0.5) * 3.4
      // Above zero is still ink; the last row is always page.
      const v = r === ROWS - 1 ? -9 : (ROWS * 0.46 + warp - r) / 1.7
      if (v > 0.25) continue
      page += `M${c * CELL} ${r * CELL}h${CELL}v${CELL}h-${CELL}Z`
      const dense = Math.max(0, Math.min(1, (v + 1.3) / 1.55))
      if (dense < 0.12 || hash(c, r) < 0.1) continue
      for (const ring of glyphRings(MONO, RAMP[Math.min(RAMP.length - 1, Math.floor(dense * RAMP.length))]!, c * CELL + 1.3, r * CELL + 5.9, 7.4)) {
        marks += ring.reduce((d, n, i) => d + (i ? (i % 2 ? ' ' : 'L') : 'M') + Math.round(n * 10) / 10, '') + 'Z'
      }
    }
  }
  return { page, marks }
}

/** Decoration, laid over the foot of the ink. */
export const Seam = memo(function Seam({ width, flat }: { width: number; flat?: boolean }) {
  const rows = flat ? DEPTH.flat : DEPTH.deep
  const { c } = useTheme()
  const { page, marks } = useMemo(() => seamPaths(width, rows), [width, rows])
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: 0, right: 0, bottom: -1, height: rows * CELL, overflow: 'hidden', pointerEvents: 'none' }}>
      <Svg width={width} height={rows * CELL}>
        <Path d={page} fill={c.bg} />
        <Path d={marks} fill={c.scheme === 'dark' ? c.faint : c.ink} />
      </Svg>
    </View>
  )
})
