import type { Group } from '@brokerhub/contracts'

/** Colour tokens. Every pair used for text on a background meets WCAG AA (4.5:1) in both schemes. */
export interface Palette {
  scheme: 'light' | 'dark'
  bg: string
  surface: string
  sunken: string
  line: string
  ink: string
  muted: string
  faint: string
  accent: string
  accentInk: string
  accentSoft: string
  danger: string
  warn: string
  overlay: string
  group: Record<Group, string>
}

export const light: Palette = {
  scheme: 'light',
  bg: '#F6F5F1',
  surface: '#FFFFFF',
  sunken: '#EEECE6',
  line: '#E2DFD6',
  ink: '#15201B',
  muted: '#55615B',
  faint: '#6F7A74',
  accent: '#0F7A5A',
  accentInk: '#FFFFFF',
  accentSoft: '#E1F2EA',
  danger: '#C8193F',
  warn: '#A75A00',
  overlay: 'rgba(10,16,14,0.45)',
  group: {
    removed: '#0B7F57',
    waiting: '#1F5FD6',
    queued: '#5F6E84',
    needs_you: '#A75A00',
    stuck: '#C8193F',
    off: '#7A7A84',
  },
}

export const dark: Palette = {
  scheme: 'dark',
  bg: '#0D1311',
  surface: '#141C19',
  sunken: '#1B2521',
  line: '#26332E',
  ink: '#EAF1ED',
  muted: '#A6B3AD',
  faint: '#83918A',
  accent: '#3DD9A0',
  accentInk: '#04261A',
  accentSoft: '#123327',
  danger: '#FF7A93',
  warn: '#F7B955',
  overlay: 'rgba(0,0,0,0.6)',
  group: {
    removed: '#3DD9A0',
    waiting: '#74A8FF',
    queued: '#9AA8BC',
    needs_you: '#F7B955',
    stuck: '#FF7A93',
    off: '#8E8E98',
  },
}

/** The "night" palette used by the confrontation screens of onboarding, whatever the system scheme. */
export const night: Palette = { ...dark, bg: '#0A100E', surface: '#111915' }

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const
export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const

/** Type scale. Sizes are base sizes; Text scales them with the OS text size setting. */
export const type = {
  display: { fontSize: 34, lineHeight: 40, fontWeight: '800' as const, letterSpacing: -0.6 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: '800' as const, letterSpacing: -0.4 },
  headline: { fontSize: 20, lineHeight: 26, fontWeight: '700' as const, letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '400' as const },
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: '600' as const },
  callout: { fontSize: 15, lineHeight: 21, fontWeight: '500' as const },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' as const },
  micro: { fontSize: 11, lineHeight: 14, fontWeight: '600' as const, letterSpacing: 0.4 },
  number: { fontSize: 28, lineHeight: 32, fontWeight: '700' as const, fontVariant: ['tabular-nums' as const] },
  mono: { fontSize: 13, lineHeight: 19, fontWeight: '400' as const },
} as const

export type TypeVariant = keyof typeof type

/** Breakpoints for web and tablets. */
export const breakpoints = { wide: 900, xwide: 1200 } as const
export const maxContentWidth = 1120
export const maxColumnWidth = 560
