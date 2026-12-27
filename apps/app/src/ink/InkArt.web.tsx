import { createElement, memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'react-native-reanimated'
import type { ArtProps } from './InkArt'
import { Stage } from './stage'

/** The picture on a canvas that fills its panel. Decoration only: hidden from screen readers, takes no touches (InkArt.tsx). */
export const InkArt = memo(function InkArt({ scene, wide, foot, aside }: ArtProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const still = useReducedMotion()
  const [stage] = useState(() => new Stage())
  // The scene first, so that the first frame after a step is already the new one's.
  useLayoutEffect(() => stage.show(scene), [stage, scene])
  useLayoutEffect(() => {
    const canvas = ref.current!
    stage.attach(canvas, still)
    return () => stage.detach(canvas)
  }, [stage, still])
  useLayoutEffect(() => {
    const canvas = ref.current!
    const fit = () => stage.size({ w: canvas.clientWidth, h: canvas.clientHeight, wide, foot, aside })
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(canvas)
    return () => watch.disconnect()
  }, [stage, still, wide, foot, aside])
  useEffect(() => {
    // Drawn once in whatever type was there, and again when Geist Mono is.
    void document.fonts?.ready.then(() => stage.refresh())
  }, [stage])
  return createElement('canvas', { ref, 'aria-hidden': true, style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' } })
})
