// Sepia Privacy's brand: one set of values for the marketing site, the app and email. Paper and ink, one muted sepia
// accent, Geist for words and Geist Mono for labels. Flat: hairline rules, small radii, no gradients. The values match
// apps/site/src/styles/global.css (the site is the reference; change both together).

export const brand = {
  name: 'Sepia Privacy',
  shortName: 'Sepia',
  domain: 'sepiaprivacy.com',
  appUrl: 'https://app.sepiaprivacy.com',
  tagline: 'Make data brokers forget you.',
  mascot: { name: 'Sepia', species: 'cuttlefish' },
} as const

export const color = {
  /** Paper: page backgrounds (--paper), quiet fills (--paper-2), stronger fills and pressed states (--paper-3). */
  paper: '#F1EEE7',
  paper2: '#E6E2D9',
  paper3: '#D9D4C9',
  /** Ink: text on paper, and the dark panels (--ink, --ink-2, --ink-3). */
  ink: '#1F1B18',
  ink2: '#2A2622',
  ink3: '#3A3531',
  /** Secondary and tertiary text on paper (--muted, --faint). */
  muted: '#5F5852',
  faint: '#716A64',
  /** The one accent: dots, references, focus rings, selection. Never a button fill. */
  sepia: '#8A5A3B',
  /** The same accent on ink, where the darker one is too dim to read (--sepia-on-ink). */
  sepiaOnInk: '#C99B76',
  /** Text on ink (--on-ink, --on-ink-muted, --on-ink-faint). */
  onInk: '#F1EEE7',
  onInkMuted: 'rgba(241,238,231,0.62)',
  onInkFaint: 'rgba(241,238,231,0.5)',
  /** Hairlines on paper and on ink (--line, --line-ink). */
  line: 'rgba(31,27,24,0.14)',
  lineInk: 'rgba(241,238,231,0.13)',
  /** Semantic only, for status (removed, failed). Not brand colours, never used for actions. */
  success: '#2E6B4E',
  alert: '#A63A2A',
} as const

export const font = {
  /** Text and headlines (weight 500 for headings, no italics). */
  sans: '"Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  /** Small uppercase labels, buttons, data and references (req-1a2b3c4d). */
  mono: '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',
} as const

/** Small, square-ish corners: buttons 4, inputs and cards 6 to 8. `pill` is for status dots and chips only. */
export const radius = { sm: 4, md: 6, lg: 8, xl: 12, pill: 999 } as const

/** Mascot poses available as transparent PNGs in packages/brand/assets/sepia-<pose>.png. App only, never the logo. */
export const POSES = [
  'neutral', 'waving', 'writing', 'thinking', 'shocked', 'proud', 'celebrating', 'camouflage', 'shield', 'envelope',
  'sleeping', 'determined', 'sad', 'pointing',
] as const
export type Pose = (typeof POSES)[number]
