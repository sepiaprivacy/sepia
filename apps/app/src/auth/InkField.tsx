import { memo, useMemo, useState } from 'react'
import { View } from 'react-native'
import { Text } from '../components/Text'
import { useTheme } from '../theme/ThemeProvider'

// The site's ink panels (apps/site/src/scripts/field.ts), standing still: a grid of the words the paperwork is made of,
// with one of the site's own shapes drawn into it by brightness alone. `envelope` is a letter on its way, `lens` the
// audit, `ring` a listing that is gone: an empty circle with one sepia dot left in it. Never the logo (LOGO.md).

const WORDS = 'DELETE · OPT OUT · § 1798.105 · § 1798.120 · DO NOT SELL · 45 DAYS · AUTHORIZED AGENT · ART. 17 GDPR · RIGHT TO ERASURE · CONFIRM IN WRITING · NO ID REQUIRED · REQ-1A2B3C4D · FINAL NOTICE · REMINDER · COMPLAINT PACKET · PIPEDA · UK GDPR · RE-SCAN · REMOVED · '
/** Inside the shape the words run on without gaps, so its outline holds. */
const SOLID = WORDS.replace(/[ ·]/g, '')
const CELL = 11
const FONT = 10
/** Geist Mono's advance is 0.6 em; the rest of the cell is letter spacing. */
const TRACK = CELL - FONT * 0.6

export type InkShape = 'envelope' | 'lens' | 'ring'

// Signed distances, copied from the site's field.ts: below zero is inside.
type V = readonly [number, number]
const circle = ([x, y]: V, cx: number, cy: number, r: number) => Math.hypot(x - cx, y - cy) - r
const box = ([x, y]: V, cx: number, cy: number, bx: number, by: number, rad: number) => {
  const qx = Math.abs(x - cx) - bx + rad
  const qy = Math.abs(y - cy) - by + rad
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad
}
const segment = ([x, y]: V, ax: number, ay: number, bx: number, by: number, r: number) => {
  const h = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
  return Math.hypot(x - ax - (bx - ax) * h, y - ay - (by - ay) * h) - r
}

const SHAPES: Record<InkShape, (p: V) => number> = {
  envelope: (p) => Math.max(box(p, 0, 0.02, 0.86, 0.56, 0.03), -Math.min(segment(p, -0.86, -0.54, 0, 0.12, 0.035), segment(p, 0.86, -0.54, 0, 0.12, 0.035))),
  lens: (p) => Math.min(Math.abs(circle(p, -0.18, -0.18, 0.52)) - 0.1, segment(p, 0.24, 0.24, 0.78, 0.78, 0.11)),
  ring: (p) => Math.abs(circle(p, 0, 0, 0.7)) - 0.035,
}

function build(cols: number, rows: number, shape: InkShape) {
  // As on the site: the shape fits the narrower side with room around it.
  const scale = Math.min(cols * 0.42, rows * 0.36) * 0.9
  return Array.from({ length: rows }, (_, r) => {
    const runs: { text: string; on: boolean }[] = []
    for (let i = 0; i < cols; i++) {
      const on = SHAPES[shape]([(i + 0.5 - cols / 2) / scale, (r + 0.5 - rows / 2) / scale]) < 0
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
export const InkField = memo(function InkField({ shape = 'envelope' }: { shape?: InkShape }) {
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
