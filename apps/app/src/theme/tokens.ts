import type { Group } from '@sepia/contracts'
import { color as brand } from '@sepia/brand'

/**
 * Colour tokens, from @sepia/brand: sepia ink on warm paper, one green for the primary action, and the "abyss" for
 * dark mode. Every text/background pair used meets WCAG AA (4.5:1) in both schemes (checked for bg, surface, sunken).
 *
 * `accent` is the action green: primary buttons, switches, the one thing to press. Everything decorative (highlights,
 * links, selection, progress) uses `brand` (sepia) or ink instead, so green keeps meaning "do this".
 */
export interface Palette {
  scheme: 'light' | 'dark'
  bg: string
  surface: string
  sunken: string
  line: string
  /** A stronger rule, for selected outlines and dividers that must be seen. */
  lineStrong: string
  ink: string
  muted: string
  faint: string
  /** Primary action only. */
  accent: string
  accentInk: string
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
  surface: '#FFFCF7',
  sunken: brand.paperDeep,
  line: '#E4D9C6',
  lineStrong: '#CDBBA0',
  ink: brand.ink,
  muted: brand.inkSoft,
  faint: '#75604F',
  accent: brand.green,
  accentInk: '#FFFFFF',
  accentSoft: brand.greenSoft,
  brand: brand.sepia,
  brandSoft: '#F1E3D2',
  danger: '#B23A26',
  dangerSoft: '#F7E1DA',
  warn: '#8F5A0A',
  overlay: 'rgba(42,29,21,0.42)',
  group: {
    removed: '#2E6B4E',
    waiting: '#2F5D8A',
    queued: '#6E6155',
    needs_you: '#94590A',
    stuck: '#B23A26',
    off: '#716558',
  },
}

export const dark: Palette = {
  scheme: 'dark',
  bg: brand.abyss,
  surface: brand.abyssRaised,
  sunken: '#1D2925',
  line: '#2A3732',
  lineStrong: '#3F4F48',
  ink: '#F2EADD',
  muted: '#C9BBA8',
  faint: '#A3937F',
  accent: '#4CC79A',
  accentInk: '#06281C',
  accentSoft: '#143328',
  brand: '#D9AE86',
  brandSoft: '#2B241D',
  danger: '#FF8E7A',
  dangerSoft: '#3A1F1A',
  warn: '#E9B35B',
  overlay: 'rgba(0,0,0,0.6)',
  group: {
    removed: '#6CC79B',
    waiting: '#86AEE0',
    queued: '#AFA190',
    needs_you: '#E9B35B',
    stuck: '#FF8E7A',
    off: '#9C9183',
  },
}

/** The "deep water" palette used by onboarding's confrontation screens, whatever the system scheme. */
export const night: Palette = { ...dark, bg: '#0B100E', surface: '#131C18' }

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const
export const radius = { sm: 8, md: 12, lg: 18, xl: 28, pill: 999 } as const

/**
 * Font families, bundled with the app (assets/fonts, loaded by expo-font; no network). Fraunces for big headlines
 * only, Inter for everything else. One file per weight, so `fontWeight` is resolved to a family by <Text>.
 */
export const fonts = {
  display: 'Fraunces-SemiBold',
  displayMedium: 'Fraunces-Medium',
  regular: 'Inter-Regular',
  medium: 'Inter-Medium',
  semibold: 'Inter-SemiBold',
  bold: 'Inter-Bold',
} as const

/** Type scale. Sizes are base sizes; Text scales them with the OS text size setting. */
export const type = {
  display: { fontSize: 36, lineHeight: 42, fontWeight: '600' as const, letterSpacing: -0.8 },
  title: { fontSize: 29, lineHeight: 35, fontWeight: '600' as const, letterSpacing: -0.5 },
  headline: { fontSize: 19, lineHeight: 25, fontWeight: '600' as const, letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '600' as const },
  callout: { fontSize: 15, lineHeight: 22, fontWeight: '400' as const },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' as const },
  micro: { fontSize: 11, lineHeight: 14, fontWeight: '600' as const, letterSpacing: 0.8 },
  number: { fontSize: 30, lineHeight: 34, fontWeight: '600' as const, fontVariant: ['tabular-nums' as const] },
  mono: { fontSize: 13, lineHeight: 19, fontWeight: '400' as const },
} as const

export type TypeVariant = keyof typeof type

/** Variants set in Fraunces. */
export const DISPLAY_VARIANTS: ReadonlySet<TypeVariant> = new Set(['display', 'title', 'number'])

/** Pick the bundled family for a weight (Inter) or the display face. */
export function familyFor(weight: string | number | undefined, display = false): string {
  const w = typeof weight === 'number' ? weight : weight === 'bold' ? 700 : weight === 'normal' || !weight ? 400 : Number(weight) || 400
  if (display) return w >= 600 ? fonts.display : fonts.displayMedium
  if (w >= 700) return fonts.bold
  if (w >= 600) return fonts.semibold
  if (w >= 500) return fonts.medium
  return fonts.regular
}

/** Breakpoints for web and tablets. */
export const breakpoints = { wide: 900, xwide: 1200 } as const
export const maxContentWidth = 1120
export const maxColumnWidth = 560
