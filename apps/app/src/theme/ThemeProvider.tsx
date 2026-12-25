import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Appearance, Platform, useColorScheme, useWindowDimensions } from 'react-native'
import { NATIVE } from '../lib/platform'
import { kv } from '../lib/storage'
import { breakpoints, dark, LARGE_TEXT, light, maxTextScale, type Palette } from './tokens'

export type SchemePref = 'system' | 'light' | 'dark'

interface ThemeValue {
  c: Palette
  pref: SchemePref
  setPref: (p: SchemePref) => void
}

const ThemeContext = createContext<ThemeValue>({ c: light, pref: 'system', setPref: () => {} })
const KEY = 'sepia.scheme'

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
  useEffect(() => {
    // On phones the keyboard, the share sheet and the in-app browser follow the choice made here, not only our pages.
    if (Platform.OS !== 'web') Appearance.setColorScheme(pref === 'system' ? 'unspecified' : pref)
  }, [pref])
  useEffect(() => {
    // The browser's own parts follow the app's scheme, not the system's: scrollbars, form controls, the focus ring and
    // selection (public/index.html).
    if (Platform.OS !== 'web') return
    const root = globalThis.document?.documentElement
    root?.style.setProperty('color-scheme', value.c.scheme)
    root?.style.setProperty('--sepia', value.c.brand)
    root?.style.setProperty('--paper', value.c.bg)
  }, [value.c])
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

/**
 * `phone`: the installed app on a phone-sized screen, never a browser. `large`: the person reads at one of the system's
 * accessibility text sizes, so what stands side by side goes one above the other. `scale`: how much bigger text is drawn
 * than designed, up to where <Text> stops growing, for the small things that sit on a line of it.
 */
export function useLayout() {
  const { width, height, fontScale } = useWindowDimensions()
  const wide = width >= breakpoints.wide
  return { width, height, wide, xwide: width >= breakpoints.xwide, phone: NATIVE && !wide, large: NATIVE && fontScale >= LARGE_TEXT, scale: NATIVE ? Math.min(Math.max(fontScale, 1), maxTextScale) : 1 }
}
