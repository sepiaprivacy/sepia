import { useEffect, useState } from 'react'
import { useFonts } from 'expo-font'
import { fonts } from './tokens'

/**
 * Bundled font files (assets/fonts, SIL Open Font License): Geist and Geist Mono, the marketing site's faces, converted
 * by scripts/build-brand-assets.mjs. Loaded from the app bundle: no runtime network fetch.
 */
const FONT_FILES = {
  [fonts.regular]: require('../../assets/fonts/Geist-Regular.ttf'),
  [fonts.medium]: require('../../assets/fonts/Geist-Medium.ttf'),
  [fonts.semibold]: require('../../assets/fonts/Geist-SemiBold.ttf'),
  [fonts.mono]: require('../../assets/fonts/GeistMono-Regular.ttf'),
  [fonts.monoMedium]: require('../../assets/fonts/GeistMono-Medium.ttf'),
}

/**
 * Load the app fonts. Resolves to true once loaded, or after a short grace period if loading fails (the system font
 * is an acceptable fallback; a blank app is not).
 */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts(FONT_FILES)
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setTimedOut(true), 2500)
    return () => clearTimeout(t)
  }, [])
  return loaded || !!error || timedOut
}
