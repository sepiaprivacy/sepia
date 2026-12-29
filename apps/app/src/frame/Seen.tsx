import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'

/** So much of it has to be on screen, in points. A short thing needs all of itself. */
const ENOUGH = 200

/** Says once that what is inside was really on screen: drawn is not seen. A yes to a page rests on it (app/help-us.tsx). */
export function Seen({ onSeen, children }: { onSeen: () => void; children: ReactNode }) {
  const at = useRef<ComponentRef<typeof View>>(null)
  const { height } = useWindowDimensions()
  const say = useRef(onSeen)
  say.current = onSeen
  useEffect(() => {
    let over = false
    const look = setInterval(() => {
      at.current?.measureInWindow((_x, y, _w, h) => {
        if (over || !h) return
        const shown = Math.min(y + h, height) - Math.max(y, 0)
        if (shown < Math.min(h, ENOUGH)) return
        over = true
        clearInterval(look)
        say.current()
      })
    }, 300)
    return () => {
      over = true
      clearInterval(look)
    }
  }, [height])
  return (
    <View ref={at} collapsable={false}>
      {children}
    </View>
  )
}
