import type { Group } from '@sepia/contracts'
import { color as brand, radius as brandRadius } from '@sepia/brand'

/**
 * Colour tokens, from @sepia/brand: the marketing site's paper and ink, one muted sepia accent. Light (paper) is the
 * default; dark mode is the site's ink panels. Every text/background pair used meets WCAG AA (4.5:1) in both schemes.
 *
 * `accent` is the primary action: an ink button on paper, a paper button on ink, like the site's buttons. Green and red
 * exist only as status colours (`group`, `danger`), never as actions. `brand` (sepia) is for small emphasis: dots,
 * labels, links, selection.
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
  group: Record<Group, string>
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
  // Status dots and the progress bar. One accent, so what is under way is a step of ink (as in the site's dashboard
  // drawing); green, sepia and red are kept for what the person should notice. Every step is 3:1 or more on paper.
  group: {
    removed: brand.success,
    waiting: '#6E665F',
    queued: '#8F8780',
    working: '#4F4741',
    needs_you: brand.sepia,
    stuck: brand.alert,
    closed: '#7D756E',
    off: '#8F8780',
  },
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
  group: {
    removed: '#7DBF9C',
    waiting: '#A39D95',
    queued: '#7F7871',
    working: '#D0CAC0',
    needs_you: brand.sepiaOnInk,
    stuck: '#E8907E',
    closed: '#928B84',
    off: '#7F7871',
  },
}

/** Onboarding's confrontation screens sit on an ink panel, whatever the system scheme. */
export const night: Palette = dark

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const
/** Small, square-ish corners, as on the site: 4 for buttons, 6 for inputs, 8 for cards. */
export const radius = brandRadius

/**
 * Font families, bundled with the app (assets/fonts, loaded by expo-font; no network). Geist for text and headlines,
 * Geist Mono for small uppercase labels, buttons and data. One file per weight, so `fontWeight` is resolved to a family
 * by <Text>.
 */
export const fonts = {
  regular: 'Geist-Regular',
  medium: 'Geist-Medium',
  semibold: 'Geist-SemiBold',
  mono: 'GeistMono-Regular',
  monoMedium: 'GeistMono-Medium',
} as const

/** Type scale, after the site: headings in Geist 500 with tight tracking, labels in Geist Mono caps. */
export const type = {
  /** The one figure a page is about, set large as on the site. */
  figure: { fontSize: 104, lineHeight: 104, fontWeight: '500' as const, letterSpacing: -5, fontVariant: ['tabular-nums' as const] },
  display: { fontSize: 36, lineHeight: 40, fontWeight: '500' as const, letterSpacing: -1 },
  title: { fontSize: 28, lineHeight: 32, fontWeight: '500' as const, letterSpacing: -0.7 },
  headline: { fontSize: 19, lineHeight: 24, fontWeight: '500' as const, letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '500' as const },
  callout: { fontSize: 15, lineHeight: 22, fontWeight: '400' as const },
  caption: { fontSize: 13, lineHeight: 19, fontWeight: '400' as const },
  micro: { fontSize: 12, lineHeight: 16, fontWeight: '400' as const, letterSpacing: 0.12, textTransform: 'uppercase' as const },
  number: { fontSize: 30, lineHeight: 34, fontWeight: '500' as const, letterSpacing: -0.6, fontVariant: ['tabular-nums' as const] },
  mono: { fontSize: 13, lineHeight: 19, fontWeight: '400' as const },
} as const

export type TypeVariant = keyof typeof type

/** Variants set in Geist Mono. */
export const MONO_VARIANTS: ReadonlySet<TypeVariant> = new Set(['micro', 'mono'])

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
export const KEEPS_WORDS: ReadonlySet<TypeVariant> = new Set(['title', 'headline', 'bodyStrong', 'micro'])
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
export const maxContentWidth = 1120
export const maxColumnWidth = 560
/** Pages made of sections: a heading column and a text column beside it on wide screens. */
export const maxSectionWidth = 920
/** One column of text: a letter, a question. */
export const maxReadingWidth = 680

/**
 * The line height a phone needs so that it cuts nothing off. iOS and Android draw only inside a line, and set Geist's
 * baseline 0.295 of the type size above its foot: a line as high as the type is large takes the top off a capital or a
 * figure (0.71 of the size, a little more when round). Browsers draw past the line, so the web keeps the tight one.
 */
export const uncutLine = (fontSize: number, lineHeight: number): number => Math.max(lineHeight, Math.ceil(fontSize * 1.06))
