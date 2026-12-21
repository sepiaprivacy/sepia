import { useEffect, useState } from 'react'
import { useFonts } from 'expo-font'
import { fonts } from './tokens'

/** Bundled font files (assets/fonts, SIL Open Font License). Loaded from the app bundle: no runtime network fetch. */
const FONT_FILES = {
  [fonts.display]: require('../../assets/fonts/Fraunces_600SemiBold.ttf'),
  [fonts.displayMedium]: require('../../assets/fonts/Fraunces_500Medium.ttf'),
  [fonts.regular]: require('../../assets/fonts/Inter_400Regular.ttf'),
  [fonts.medium]: require('../../assets/fonts/Inter_500Medium.ttf'),
  [fonts.semibold]: require('../../assets/fonts/Inter_600SemiBold.ttf'),
  [fonts.bold]: require('../../assets/fonts/Inter_700Bold.ttf'),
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
