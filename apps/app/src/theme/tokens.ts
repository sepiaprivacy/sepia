import { color as brand, radius as brandRadius } from '@sepia/brand'

/**
 * Colour tokens, from @sepia/brand: the marketing site's paper and ink, one muted sepia accent. Light (paper) is the
 * default; dark mode is the site's ink panels. Every text/background pair used meets WCAG AA (4.5:1) in both schemes.
 *
 * `accent` is the primary action: an ink button on paper, a paper button on ink, like the site's buttons. Red
 * exists only for a failed action (`danger`). There is no green. `brand` (sepia) is for small emphasis: the caret,
 * a line under or through a name, the focus ring, selection.
 */
export interface Palette {
  scheme: 'light' | 'dark'
  bg: string
  surface: string
  sunken: string
  /** A step deeper than sunken: hover and pressed fills on quiet buttons. */
  sunken2: string
  line: string
  /** A stronger rule, for input borders, selected outlines and dividers that must be seen. */
  lineStrong: string
  ink: string
  muted: string
  faint: string
  /** Primary action fill and its text. */
  accent: string
  accentInk: string
  /** Hover fill for the primary action. */
  accentSoft: string
  /** Sepia: dots, references, links, focus rings, selection. */
  brand: string
  /** What is picked, or needs a second look: a quiet fill, never a second accent. */
  brandSoft: string
  danger: string
  dangerSoft: string
  /** Something to look at. The accent again: there is one. */
  warn: string
  overlay: string
  /** The second material: ink, where the proof lies. */
  panel: string
  /** Paper laid on it: a letter, a page. It stays paper in the dark. */
  sheet: string
  /** The edge of what lies under the first sheet. */
  sheetUnder: string
  /** Behind the words of a proof we rely on. The words on it are always ink. */
  mark: string
}

export const light: Palette = {
  scheme: 'light',
  bg: brand.paper,
  surface: brand.paper,
  sunken: brand.paper2,
  sunken2: brand.paper3,
  line: brand.line,
  lineStrong: 'rgba(31,27,24,0.3)',
  ink: brand.ink,
  muted: brand.muted,
  faint: brand.faint,
  accent: brand.ink,
  accentInk: brand.onInk,
  accentSoft: brand.ink3,
  brand: brand.sepia,
  brandSoft: brand.paper2,
  danger: brand.alert,
  dangerSoft: '#EEDDD6',
  warn: brand.sepia,
  overlay: 'rgba(31,27,24,0.45)',
  panel: brand.ink,
  sheet: brand.paper,
  sheetUnder: brand.paper3,
  mark: '#DDC9B6',
}

/**
 * The site's ink panels. Muted and faint are the site's on-ink alphas flattened onto ink, so they stay solid hex values
 * (some components append a hex alpha to a colour).
 */
export const dark: Palette = {
  scheme: 'dark',
  bg: brand.ink,
  surface: brand.ink2,
  sunken: brand.ink3,
  sunken2: '#4A443F',
  line: brand.lineInk,
  lineStrong: 'rgba(241,238,231,0.28)',
  ink: brand.onInk,
  muted: '#B2AEA7',
  faint: '#9A958F',
  accent: brand.paper,
  accentInk: brand.ink,
  accentSoft: brand.paper2,
  brand: brand.sepiaOnInk,
  brandSoft: brand.ink3,
  danger: '#E8907E',
  dangerSoft: '#3D2620',
  warn: brand.sepiaOnInk,
  overlay: 'rgba(0,0,0,0.6)',
  panel: brand.ink2,
  sheet: brand.paper2,
  sheetUnder: '#B2AEA7',
  mark: '#DDC9B6',
}

/** Onboarding's confrontation screens sit on an ink panel, whatever the system scheme. */
export const night: Palette = dark

/** What is drawn on the panel of a page in this palette, and on a sheet that lies there. */
const onPanel = { light: { ...dark, bg: light.panel, panel: light.panel, sheet: light.sheet, sheetUnder: light.sheetUnder }, dark: { ...dark, bg: dark.panel, surface: brand.ink3, line: 'rgba(241,238,231,0.18)' } } satisfies Record<string, Palette>
export const panelOf = (c: Palette): Palette => onPanel[c.scheme]
const onSheet = new Map<string, Palette>()
export function sheetOf(c: Palette): Palette {
  const known = onSheet.get(c.sheet)
  if (known) return known
  const made = { ...light, bg: c.sheet, surface: c.sheet, sunken: c.sheet === light.sheet ? brand.paper2 : brand.paper3 }
  onSheet.set(c.sheet, made)
  return made
}

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const
/** From the edge of the screen to the words: a phone, a wide screen, and the least on one. */
export const margin = { phone: 20, wide: 64, least: 32 } as const
/** Small, square-ish corners, as on the site: 4 for buttons, 6 for inputs, 8 for cards. */
export const radius = brandRadius

/**
 * Font families, bundled with the app (assets/fonts, loaded by expo-font; no network). Geist for text and headlines,
 * Geist Mono for letters and web addresses. One file per weight, so `fontWeight` is resolved to a family
 * by <Text>.
 */
export const fonts = {
  regular: 'Geist-Regular',
  medium: 'Geist-Medium',
  semibold: 'Geist-SemiBold',
  mono: 'GeistMono-Regular',
  monoMedium: 'GeistMono-Medium',
} as const

/**
 * The type scale: Geist in one size for each job, and Geist Mono for letters and web addresses only. Nothing is set in capitals.
 * `wide` holds what is larger beside a panel (WIDE_TYPE), `small` what is smaller on the narrowest phones (NARROW_TYPE).
 */
export const type = {
  /** A figure on the page of prices. */
  number: { fontSize: 30, lineHeight: 34, fontWeight: '500' as const, letterSpacing: -0.6, fontVariant: ['tabular-nums' as const] },
  /** The sentence Home opens with. */
  answer: { fontSize: 35, lineHeight: 38, fontWeight: '500' as const, letterSpacing: -1.05 },
  /** The sentence of every other page. */
  title: { fontSize: 33, lineHeight: 36, fontWeight: '500' as const, letterSpacing: -0.92 },
  lead: { fontSize: 19, lineHeight: 29, fontWeight: '400' as const, letterSpacing: -0.23 },
  heading: { fontSize: 19, lineHeight: 25, fontWeight: '500' as const, letterSpacing: -0.23 },
  /** The first line of a row. */
  item: { fontSize: 17, lineHeight: 23, fontWeight: '400' as const },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '500' as const },
  small: { fontSize: 15, lineHeight: 22, fontWeight: '400' as const },
  mono: { fontSize: 13, lineHeight: 20, fontWeight: '400' as const },
} as const

/** On a wide screen. */
export const WIDE_TYPE: Partial<Record<keyof typeof type, { fontSize: number; lineHeight: number; letterSpacing?: number }>> = {
  answer: { fontSize: 64, lineHeight: 65, letterSpacing: -2.4 },
  title: { fontSize: 46, lineHeight: 48, letterSpacing: -1.45 },
  lead: { fontSize: 22, lineHeight: 34, letterSpacing: -0.26 },
  heading: { fontSize: 21, lineHeight: 27, letterSpacing: -0.25 },
  body: { fontSize: 17, lineHeight: 26 },
}
/** On a phone 360 wide or less. */
export const NARROW_TYPE: typeof WIDE_TYPE = { answer: { fontSize: 32, lineHeight: 35, letterSpacing: -0.96 }, title: { fontSize: 30, lineHeight: 33, letterSpacing: -0.84 } }

export type TypeVariant = keyof typeof type

/** Variants set in Geist Mono. */
export const MONO_VARIANTS: ReadonlySet<TypeVariant> = new Set(['mono'])

/** Pick the bundled family for a weight: Geist, or Geist Mono. Geist stops at SemiBold; heavier weights use it. */
export function familyFor(weight: string | number | undefined, mono = false): string {
  const w = typeof weight === 'number' ? weight : weight === 'bold' ? 700 : weight === 'normal' || !weight ? 400 : Number(weight) || 400
  if (mono) return w >= 500 ? fonts.monoMedium : fonts.mono
  if (w >= 600) return fonts.semibold
  if (w >= 500) return fonts.medium
  return fonts.regular
}

/** Behind each face, the system's own of the same kind: in a browser a name in a script Geist lacks fell back to a serif. */
const BEHIND = { sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace' } as const
/** The face for a style: a browser takes a list of them, a phone one name (and finds other scripts by itself). */
export const faceOf = (family: string, web: boolean): string => (web ? `"${family}", ${family.startsWith('GeistMono') ? BEHIND.mono : BEHIND.sans}` : family)

/** How far text follows the system's text size: past this a word no longer fits on a small phone. */
export const maxTextScale = 2.2
/** Words set by themselves: a name, a question, a label. A long word in a paragraph may break; in one of these it reads as a fault. */
export const KEEPS_WORDS: ReadonlySet<TypeVariant> = new Set(['answer', 'title', 'heading', 'item', 'bodyStrong'])
/**
 * How far such a text may follow the system's size, so that its longest word still fits on a line of a phone this wide: a
 * site called "menstoppingviolence.org" does not at twice the size. Never below 22 points: somebody who needs large text can
 * read a broken word, and not a small one.
 */
export function wordScale(text: string, fontSize: number, cap: number, width: number, mono = false): number {
  const longest = Math.max(1, ...text.split(/\s+/).map((w) => w.length))
  // The page's margins and an arrow beside it; and the width of a letter, as a share of its size, in the two typefaces.
  const least = Math.min(cap, Math.max(1, 22 / fontSize))
  return Math.max(least, Math.min(cap, (width - 80) / (longest * fontSize * (mono ? 0.62 : 0.56))))
}
/** From here on (iOS "AX1" is 1.6, Android's largest 2) labels and values no longer share a line. */
export const LARGE_TEXT = 1.5

/** Breakpoints for web and tablets. */
export const breakpoints = { wide: 900, xwide: 1200 } as const
/** One column of text on the pages outside the app: prices, a question. */
export const maxReadingWidth = 680
/** The page of prices. */
export const maxContentWidth = 1120

/**
 * The line height a phone needs so that it cuts nothing off. iOS and Android draw only inside a line, and set Geist's
 * baseline 0.295 of the type size above its foot: a line as high as the type is large takes the top off a capital or a
 * figure (0.71 of the size, a little more when round). Browsers draw past the line, so the web keeps the tight one.
 */
export const uncutLine = (fontSize: number, lineHeight: number): number => Math.max(lineHeight, Math.ceil(fontSize * 1.06))
