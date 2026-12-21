// Sepia Privacy's brand: one set of values for the marketing site, the app and email. The idea behind it: sepia ink
// on warm paper (letters, records, the paper trail we make brokers answer to), with one sharp green for action.
// Deliberately not the purple-gradient, glassy look of generic AI products.

export const brand = {
  name: 'Sepia Privacy',
  shortName: 'Sepia',
  domain: 'sepiaprivacy.com',
  appUrl: 'https://app.sepiaprivacy.com',
  tagline: 'Make data brokers forget you.',
  mascot: { name: 'Sepia', species: 'cuttlefish' },
} as const

export const color = {
  /** Paper: page backgrounds. */
  paper: '#F6F1E7',
  paperDeep: '#EDE4D3',
  /** Sepia ink: text and line work. */
  ink: '#2A1D15',
  inkSoft: '#5C4636',
  inkFaint: '#8C7563',
  /** The ink color itself, for accents, rules, highlights. */
  sepia: '#8A5A3B',
  sepiaLight: '#C79A72',
  /** The one action color. Matches the app's accent. */
  green: '#0F7A5A',
  greenDeep: '#0A5A42',
  greenSoft: '#DCEFE6',
  /** Night mode / the "deep water" sections. */
  abyss: '#0E1412',
  abyssRaised: '#16201C',
  /** Warnings that matter (broker refusals, exposures). */
  alert: '#C8402B',
  /** Mascot palette (docs/SEPIA.md). */
  mantle: '#E9D3B4',
  fin: '#F2B9A0',
} as const

export const font = {
  /** Display: an editorial serif with ink-trap character, for headlines only. */
  display: '"Fraunces", "Iowan Old Style", Georgia, serif',
  /** Text and UI. */
  sans: '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  /** Data, letters, references (req-1a2b3c4d). */
  mono: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
} as const

export const radius = { sm: 8, md: 12, lg: 18, xl: 28, pill: 999 } as const

/** Mascot poses available as transparent PNGs in packages/brand/assets/sepia-<pose>.png. */
export const POSES = [
  'neutral', 'waving', 'writing', 'thinking', 'shocked', 'proud', 'celebrating', 'camouflage', 'shield', 'envelope',
  'sleeping', 'determined', 'sad', 'pointing',
] as const
export type Pose = (typeof POSES)[number]
