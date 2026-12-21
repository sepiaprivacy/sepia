import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useColorScheme, useWindowDimensions } from 'react-native'
import { kv } from '../lib/storage'
import { breakpoints, dark, light, type Palette } from './tokens'

export type SchemePref = 'system' | 'light' | 'dark'

interface ThemeValue {
  c: Palette
  pref: SchemePref
  setPref: (p: SchemePref) => void
}

const ThemeContext = createContext<ThemeValue>({ c: light, pref: 'system', setPref: () => {} })
const KEY = 'brokerhub.scheme'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme()
  const [pref, setPrefState] = useState<SchemePref>('system')
  useEffect(() => {
    void kv.get<SchemePref>(KEY).then((p) => p && setPrefState(p))
  }, [])
  const value = useMemo<ThemeValue>(() => {
    const scheme = pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref
    return {
      c: scheme === 'dark' ? dark : light,
      pref,
      setPref: (p) => {
        setPrefState(p)
        void kv.set(KEY, p)
      },
    }
  }, [pref, system])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

/** Current palette. Pass an override (e.g. the night palette) through PaletteOverride. */
export function useTheme() {
  return useContext(ThemeContext)
}

/** Force a palette for a subtree (onboarding's dark confrontation screens). */
export function PaletteOverride({ palette, children }: { palette: Palette; children: ReactNode }) {
  const parent = useContext(ThemeContext)
  const value = useMemo(() => ({ ...parent, c: palette }), [parent, palette])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useLayout() {
  const { width, height } = useWindowDimensions()
  return { width, height, wide: width >= breakpoints.wide, xwide: width >= breakpoints.xwide }
}
