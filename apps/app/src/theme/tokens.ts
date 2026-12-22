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
  /** Sepia: highlights, links, selection, quiet emphasis. */
  brand: string
  brandSoft: string
  danger: string
  dangerSoft: string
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
  brandSoft: '#E8DED2',
  danger: brand.alert,
  dangerSoft: '#EEDDD6',
  warn: '#85581A',
  overlay: 'rgba(31,27,24,0.45)',
  group: {
    removed: brand.success,
    waiting: '#3C5F80',
    queued: '#6A625B',
    working: '#5B5F8A',
    needs_you: '#8A5A1E',
    stuck: brand.alert,
    closed: '#5C6670',
    off: '#7A736C',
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
  brand: '#C99B76',
  brandSoft: '#3A2F27',
  danger: '#E8907E',
  dangerSoft: '#3D2620',
  warn: '#D9AE6A',
  overlay: 'rgba(0,0,0,0.6)',
  group: {
    removed: '#7DBF9C',
    waiting: '#8FB0D6',
    queued: '#ADA79F',
    working: '#A9ADDA',
    needs_you: '#D9AE6A',
    stuck: '#E8907E',
    closed: '#A3ADB8',
    off: '#958F88',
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

/** Breakpoints for web and tablets. */
export const breakpoints = { wide: 900, xwide: 1200 } as const
export const maxContentWidth = 1120
export const maxColumnWidth = 560
