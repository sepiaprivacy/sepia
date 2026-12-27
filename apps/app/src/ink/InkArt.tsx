import { memo, startTransition, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { View } from 'react-native'
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'
import { color } from '@sepia/brand'
import { Text } from '../components/Text'
import { isGlobe, wallOf, type Panel, type Scene } from './scene'
import { globeInk, nearness, TENTHS, wallRows, type Ink, type Run } from './still'

/** How long a company stays bright under its line once its letter has gone (stage.ts). */
const FRESH_MS = 4000

export interface ArtProps {
  scene: Scene
  /** The panel stands beside the page. */
  wide: boolean
  /** At the foot of the panel, what the seam covers. */
  foot: number
  /** Leave the left side to a read-out. */
  aside: boolean
}

/**
 * The picture on a phone (InkArt.web.tsx draws the browser's). Decoration only: hidden from screen readers, takes no
 * touches. It is worked out after the page itself has been drawn, so it never holds up a key press or a step.
 */
export const InkArt = memo(function InkArt({ scene, wide, foot, aside }: ArtProps) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const reduced = useReducedMotion()
  const w = size?.w
  const h = size?.h
  const panel = useMemo<Panel | null>(() => (w && h ? { w, h, wide, foot, aside } : null), [w, h, wide, foot, aside])
  const shown = useDeferredValue(scene)
  // One picture stays while its own words change (a name being typed); another one fades in over it.
  const id = shown.kind === 'line' ? `line ${nearness(shown.text)} ${!!shown.alone}` : shown.kind === 'large' ? `large ${shown.fine ? '' : shown.lines.join()}` : shown.kind === 'shape' ? shown.shape : shown.kind === 'map' ? shown.place : shown.kind
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        // The first picture too is worked out after the page stands and can be used.
        startTransition(() => setSize((s) => (s && Math.abs(s.w - width) < 1 && Math.abs(s.h - height) < 1 ? s : { w: width, h: height })))
      }}
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', pointerEvents: 'none' }}
    >
      {panel ? (
        <Animated.View key={id} entering={reduced ? undefined : FadeIn.duration(450)} exiting={reduced ? undefined : FadeOut.duration(250)} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
          {isGlobe(shown) ? <Globe scene={shown} panel={panel} near={shown.kind === 'line' ? nearness(shown.text) : 0} /> : <Wall scene={shown} panel={panel} />}
        </Animated.View>
      ) : null}
    </View>
  )
})

const Inks = memo(function Inks({ inks, panel }: { inks: Ink[]; panel: Panel }) {
  return (
    <Svg width={panel.w} height={panel.h} viewBox={`0 0 ${panel.w * TENTHS} ${panel.h * TENTHS}`} style={{ position: 'absolute', top: 0, left: 0 }}>
      {inks.map((ink, i) => (
        <Path key={i} d={ink.d} fill={ink.accent ? color.sepiaOnInk : color.onInk} fillOpacity={ink.opacity} />
      ))}
    </Svg>
  )
})

/** Companies whose letter went since this picture was last asked for: bright for a few seconds, then dim like the others. */
function useFresh(struck: readonly string[]): ReadonlySet<string> {
  const reduced = useReducedMotion()
  const seen = useRef(new Set<string>())
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set(reduced ? [] : struck))
  const key = struck.join('|')
  useEffect(() => {
    const now = struck.filter((n) => !seen.current.has(n))
    now.forEach((n) => seen.current.add(n))
    if (!now.length || reduced) return
    setFresh((f) => new Set([...f, ...now]))
    // Not taken back when another one follows: each has its own few seconds.
    setTimeout(() => setFresh((f) => new Set([...f].filter((n) => !now.includes(n)))), FRESH_MS)
  }, [key, reduced])
  return fresh
}
const NONE: readonly string[] = []

/** The line somebody writes into is a layer of its own: a key press draws that line again and nothing else. */
function Globe({ scene, panel, near }: { scene: Scene; panel: Panel; near: number }) {
  const key = scene.kind === 'companies' ? JSON.stringify(scene) : `${scene.kind} ${near}`
  const fresh = useFresh(scene.kind === 'companies' ? scene.struck : NONE)
  const others = useMemo(() => globeInk(scene, panel, 'others', fresh), [key, panel, fresh])
  const text = scene.kind === 'line' ? scene.text : ''
  const mine = useMemo(() => globeInk(scene, panel, 'name'), [key, text, panel])
  return (
    <>
      <Inks inks={others} panel={panel} />
      <Inks inks={mine} panel={panel} />
    </>
  )
}

function Wall({ scene, panel }: { scene: Scene; panel: Panel }) {
  const { rows, cell, dot } = useMemo(() => {
    const wall = wallOf(scene, panel)
    return { rows: wall ? wallRows(wall) : [], cell: wall?.cell ?? 1, dot: wall?.dot }
  }, [scene, panel])
  return (
    <>
      {rows.map((runs, r) => (
        <Row key={r} runs={runs} cell={cell} />
      ))}
      {dot ? <View style={{ position: 'absolute', left: dot.x - 5, top: dot.y - 5, width: 10, height: 10, borderRadius: 5, backgroundColor: color.sepiaOnInk }} /> : null}
    </>
  )
}

/** The rare character of a wall in the accent, as faint as on the site. */
const ACCENT = `${color.sepiaOnInk}99`

const Row = memo(
  function Row({ runs, cell }: { runs: Run[]; cell: number }) {
    const size = Math.floor(cell * 0.93 * 10) / 10
    // Geist Mono's advance is 0.6 of its size; the rest of the cell is letter spacing.
    const type = { fontSize: size, lineHeight: cell, letterSpacing: cell - size * 0.6 }
    return (
      <Text variant="mono" maxFontSizeMultiplier={1} allowFontScaling={false} numberOfLines={1} ellipsizeMode="clip" style={[type, { width: 4000, height: cell, whiteSpace: 'pre' } as object]}>
        {runs.map((run, i) => (
          <Text key={i} variant="mono" allowFontScaling={false} color={run.accent ? ACCENT : `rgba(241,238,231,${run.opacity})`} style={[type, run.opacity > 0.7 ? { fontWeight: '500' } : null]}>
            {run.text}
          </Text>
        ))}
      </Text>
    )
  },
  (a, b) => a.cell === b.cell && a.runs.length === b.runs.length && a.runs.every((x, i) => x.text === b.runs[i]!.text && x.opacity === b.runs[i]!.opacity && x.accent === b.runs[i]!.accent),
)
