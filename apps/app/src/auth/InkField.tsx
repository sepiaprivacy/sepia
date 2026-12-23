import { memo, useMemo, useState } from 'react'
import { View } from 'react-native'
import { Text } from '../components/Text'
import { useTheme } from '../theme/ThemeProvider'

// The site's ink panels (apps/site/src/scripts/field.ts), standing still: a grid of the words the paperwork is made of,
// with one shape drawn into it by brightness alone. `sepia` is the cuttlefish of the home page; `ring` is the site's
// sign for a removed listing, an empty circle with one sepia dot left in it.

const WORDS = 'DELETE · OPT OUT · § 1798.105 · § 1798.120 · DO NOT SELL · 45 DAYS · AUTHORIZED AGENT · ART. 17 GDPR · RIGHT TO ERASURE · CONFIRM IN WRITING · NO ID REQUIRED · REQ-1A2B3C4D · FINAL NOTICE · REMINDER · COMPLAINT PACKET · PIPEDA · UK GDPR · RE-SCAN · REMOVED · '
/** Inside the shape the words run on without gaps, so its outline holds. */
const SOLID = WORDS.replace(/[ ·]/g, '')
const CELL = 11
const FONT = 10
/** Geist Mono's advance is 0.6 em; the rest of the cell is letter spacing. */
const TRACK = CELL - FONT * 0.6

export type InkShape = 'sepia' | 'ring'

const segment = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
  const h = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
  return Math.hypot(x - ax - (bx - ax) * h, y - ay - (by - ay) * h)
}

/** In unit space, about -1 to 1: is this point part of the shape? */
const INSIDE: Record<InkShape, (x: number, y: number) => boolean> = {
  sepia: (px, y) => {
    const x = Math.abs(px)
    // Eyes stay open.
    if (Math.hypot(x - 0.21, y - 0.12) < 0.1) return false
    // The mantle: pointed at the top, round at the bottom.
    const t = Math.max(0, (y + 0.95) / 1.05)
    const half = y < 0.1 ? 0.58 * Math.sin(Math.min(1, t) ** 0.8 * (Math.PI / 2)) : 0.58 * Math.sqrt(Math.max(0, 1 - ((y - 0.1) / 0.44) ** 2))
    if (y > -0.95 && y < 0.54) {
      if (x < half) return true
      // A thin gap keeps the fins apart from the body, as in the logo.
      if (x < half + 0.045) return false
    }
    // Three scallops of fin on each side, then three arms.
    if ([-0.2, 0.06, 0.32].some((fy, i) => Math.hypot(x - [0.6, 0.66, 0.56][i]!, y - fy) < 0.13)) return true
    return segment(x, y, 0, 0.6, 0, 1) < 0.05 || segment(x, y, 0.27, 0.58, 0.34, 0.8) < 0.05 || segment(x, y, 0.34, 0.8, 0.52, 0.96) < 0.05
  },
  ring: (x, y) => Math.abs(Math.hypot(x, y) - 0.72) < 0.045,
}

function build(cols: number, rows: number, shape: InkShape) {
  const scale = Math.min(cols, rows) * 0.36
  return Array.from({ length: rows }, (_, r) => {
    const runs: { text: string; on: boolean }[] = []
    for (let i = 0; i < cols; i++) {
      const on = INSIDE[shape]((i + 0.5 - cols / 2) / scale, (r + 0.5 - rows / 2) / scale)
      const from = on ? SOLID : WORDS
      const ch = from[(i + r * 13) % from.length]!
      const last = runs[runs.length - 1]
      if (last && last.on === on) last.text += ch
      else runs.push({ text: ch, on })
    }
    return runs
  })
}

/** Decoration only: hidden from screen readers, never moves, takes no touches. */
export const InkField = memo(function InkField({ shape = 'sepia' }: { shape?: InkShape }) {
  const { c } = useTheme()
  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null)
  const lines = useMemo(() => (size ? build(size.cols, size.rows, shape) : []), [size, shape])
  const cell = { fontSize: FONT, lineHeight: CELL, letterSpacing: TRACK }
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        const next = { cols: Math.ceil(width / CELL), rows: Math.ceil(height / CELL) }
        setSize((s) => (s && s.cols === next.cols && s.rows === next.rows ? s : next))
      }}
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', pointerEvents: 'none' }}
    >
      {lines.map((runs, r) => (
        <Text key={r} variant="mono" maxFontSizeMultiplier={1} style={[cell, { width: 4000, whiteSpace: 'pre' } as object]}>
          {runs.map((run, i) => (
            <Text key={i} variant="mono" color={run.on ? 'rgba(241,238,231,0.88)' : 'rgba(241,238,231,0.08)'} style={cell}>
              {run.text}
            </Text>
          ))}
        </Text>
      ))}
      {shape === 'ring' && size ? <View style={{ position: 'absolute', left: (size.cols * CELL) / 2 - 5, top: (size.rows * CELL) / 2 - 5, width: 10, height: 10, borderRadius: 5, backgroundColor: c.brand }} /> : null}
    </View>
  )
})
