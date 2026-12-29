import { createContext, useContext, type ReactNode } from 'react'

/** Which proof lies on the ink, and how a row lays its own there. Set by the page's frame (components/Screen.tsx). */
export interface Laid {
  open: string | null
  lay: (id: string | null) => void
  /** The proof of a row. Null: it has none. */
  proof: (id: string) => ReactNode
  /** Wide: from a row's right edge to the ink. Phones: null, and the proof opens under the row. */
  toInk: number | null
}
export const LaidContext = createContext<Laid>({ open: null, lay: () => {}, proof: () => null, toInk: null })
export const useLaid = () => useContext(LaidContext)

/** Is the app's own line of places drawn over wide pages? Set by the root layout: only for somebody who is inside. */
export const InsideContext = createContext(false)
