import type { CSSProperties } from 'react'
import { faceOf, fonts, night, radius, type Palette } from '../theme/tokens'

/** The line around what can be pressed or typed in: 3 to 1 at least, on paper and on ink. */
const EDGE = 'color-mix(in srgb, currentColor 55%, transparent)'

/** The app's colours, for the rules below. */
export const colours = (c: Palette): CSSProperties =>
  ({ '--ink': c.ink, '--muted': c.muted, '--bg': c.bg, '--sunken': c.sunken, '--line': c.line, '--line-strong': c.lineStrong, '--edge': EDGE, '--fill': c.accent, '--on-fill': c.accentInk, '--fill-soft': c.accentSoft, '--bad': c.danger }) as CSSProperties

const REGULAR = faceOf(fonts.regular, true)
const MEDIUM = faceOf(fonts.medium, true)

/**
 * The panel's own look: the answer large on ink, everything else on paper in one column of a comfortable width. Words, weight and place say what
 * matters; the one colour is for trouble. Only pages of the panel load it.
 */
export const css = `
.adm { flex: 1; min-width: 0; height: 100%; overflow-y: auto; background: var(--bg); color: var(--ink); font: 16px/24px ${REGULAR}; -webkit-text-size-adjust: 100%; }
.adm *, .adm *::before { box-sizing: border-box; }
.adm h1, .adm h2, .adm h3, .adm p, .adm dl, .adm dd, .adm ul, .adm ol { margin: 0; padding: 0; font-weight: normal; }
.adm ul, .adm ol { list-style: none; }
.adm a { color: inherit; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.adm a:hover { text-decoration-color: currentColor; }
.adm .quiet { color: var(--muted); }
.adm .bad { color: var(--bad); }
.adm strong { font-family: ${MEDIUM}; font-weight: normal; }
.adm .unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.adm .skip { position: absolute; z-index: 2; left: 8px; top: -60px; padding: 10px 14px; background: var(--bg); color: var(--ink); }
.adm .skip:focus { top: 8px; }
.adm .wrap { width: 100%; max-width: 844px; margin: 0 auto; padding: 0 32px; }
.adm .row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; }

.adm nav, .adm .top { background: ${night.bg}; color: ${night.ink}; }
.adm nav .wrap { display: flex; align-items: center; gap: 28px; min-height: 72px; }
.adm nav ul { display: flex; flex: 1; gap: 28px; }
.adm nav li:last-child { margin-left: auto; }
.adm nav a { display: flex; align-items: center; min-height: 44px; color: ${night.muted}; text-decoration: none; }
.adm nav a:hover, .adm nav a[aria-current] { color: ${night.ink}; }
.adm nav a[aria-current] { box-shadow: inset 0 -1px ${night.ink}; }
.adm nav li:last-child a { font-size: 15px; }
.adm main { outline: none; }
.adm .top { padding: 40px 0 52px; border-bottom: 1px solid ${night.line}; }
.adm h1 { font: 42px/48px ${MEDIUM}; letter-spacing: -1.4px; text-wrap: balance; overflow-wrap: anywhere; }
.adm h1:focus { outline: none; }
.adm h1.waiting { color: ${night.muted}; }
.adm .top p { margin-top: 16px; max-width: 660px; color: ${night.muted}; font-size: 19px; line-height: 29px; text-wrap: pretty; }
.adm .top .row { margin-top: 24px; }
.adm .top a:focus-visible, .adm nav a:focus-visible, .adm .top button:focus-visible { outline-color: ${night.brand}; }

.adm .body { display: grid; gap: 52px; grid-template-columns: minmax(0, 1fr); padding-top: 44px; padding-bottom: 88px; }
.adm h2 { font: 22px/28px ${MEDIUM}; letter-spacing: -0.4px; margin-bottom: 14px; }
.adm .note { margin: -8px 0 16px; }
.adm h3 { font: 16px/24px ${MEDIUM}; }
.adm .text { max-width: 660px; text-wrap: pretty; }
.adm .text + .text { margin-top: 10px; }

.adm .lines .text { font-size: 18px; line-height: 28px; }

.adm .btn { min-height: 44px; padding: 0 18px; border: 1px solid var(--edge); border-radius: ${radius.sm}px; background: transparent; color: inherit; font: 15px ${MEDIUM}; cursor: pointer; }
.adm .btn:hover { background: var(--sunken); }
.adm .btn.main { border-color: var(--fill); background: var(--fill); color: var(--on-fill); }
.adm .btn.main:hover { background: var(--fill-soft); }
.adm .btn.text { min-height: 32px; padding: 4px 0; border: 0; font: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.adm .btn.text + .btn.text { margin-top: 0; }
.adm .text .btn.text { min-height: 0; margin: -4px 0; }
.adm .btn.text:hover { background: none; text-decoration-color: currentColor; }
.adm .btn:disabled, .adm .btn[aria-disabled] { opacity: 0.5; cursor: default; }
.adm .top .btn:hover { background: ${night.sunken}; }

.adm .needs { max-width: 660px; }
.adm .needs > li { padding: 20px 0; border-top: 1px solid var(--line); }
.adm .needs > li:first-child { padding-top: 0; border-top: 0; }
.adm .needs > li:last-child { padding-bottom: 0; }
.adm .need { max-width: 660px; }
.adm .need h3 { font-size: 18px; line-height: 26px; }
.adm .need h3 + p { margin-top: 2px; }
.adm .need .row { margin-top: 4px; }
.adm .need .row a { display: inline-flex; align-items: center; min-height: 32px; }
.adm .copied { white-space: pre-line; overflow-wrap: anywhere; }
.adm .stack { display: grid; gap: 28px; }
.adm .stack.small { gap: 10px; }

.adm summary { width: fit-content; min-height: 32px; padding: 4px 0; cursor: pointer; list-style: none; }
.adm summary::-webkit-details-marker { display: none; }
.adm summary::after { content: 'Show'; margin-left: 10px; color: var(--muted); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.adm summary:hover::after { color: var(--ink); }
.adm details[open] > summary::after { content: 'Hide'; }
.adm details > div { margin-top: 12px; }
.adm h2 + details, .adm ul + details { margin-top: 12px; }
.adm .names { line-height: 32px; }

.adm .find { width: 100%; max-width: 340px; height: 46px; padding: 0 14px; border: 1px solid var(--edge); border-radius: ${radius.md}px; background: var(--bg); color: var(--ink); font: 16px ${REGULAR}; }
.adm .find::placeholder { color: var(--muted); }
.adm .find:focus-visible { outline-offset: -1px; }
.adm input[type="date"].find { max-width: 170px; }
.adm .views { display: flex; flex-wrap: wrap; gap: 4px 20px; }
.adm .views button { min-height: 44px; padding: 0; border: 0; background: none; color: var(--muted); font: inherit; cursor: pointer; }
.adm .views button:hover { color: var(--ink); }
.adm .views button[aria-pressed="true"] { color: var(--ink); box-shadow: inset 0 -1px var(--ink); }

.adm .sites > li { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, 1fr); gap: 0 24px; padding: 13px 0; border-top: 1px solid var(--line); }
.adm .sites > li.cap { padding: 0 0 8px; border: 0; color: var(--muted); }
.adm .sites.one > li:first-child { border-top: 0; }
.adm .sites h3 a, .adm .fine h3 a { text-decoration: none; }
.adm .sites h3 a:hover, .adm .fine h3 a:hover { text-decoration: underline; }
.adm .sites .ask { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.adm .sites .when { display: block; color: var(--muted); }
.adm .fine { max-width: 660px; }
.adm .fine > li { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 45px; border-top: 1px solid var(--line); }
.adm .fine > li:first-child { border-top: 0; }
.adm .sites + .fine > li:first-child { border-top: 1px solid var(--line); }
.adm .sites + .fine { max-width: none; }
.adm .fine h3 { flex-shrink: 0; }
.adm .fine h3 a { display: flex; align-items: center; min-height: 44px; }
.adm .fine .quiet { text-align: right; }

.adm .shot { margin: 0; }
.adm .shot > :first-child { width: 100%; overflow: hidden; border: 1px solid var(--line); border-radius: ${radius.md}px; }
.adm figcaption { margin-top: 10px; color: var(--muted); }

.adm .days, .adm .waits { max-width: 660px; }
.adm .days > li { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 0 20px; padding: 14px 0; border-top: 1px solid var(--line); }
.adm .days > li:first-child { padding-top: 0; border-top: 0; }
.adm .days ul { display: grid; gap: 6px; }
.adm .days ul > li { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 0 12px; }
.adm .days time { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.adm .days p { overflow-wrap: anywhere; }
.adm .days + .btn { margin-top: 8px; }

.adm table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.adm caption { padding-bottom: 16px; color: var(--muted); text-align: left; }
.adm thead th { padding: 0 20px 8px 0; color: var(--muted); font-weight: normal; text-align: left; white-space: nowrap; }
.adm tbody th, .adm tbody td { padding: 11px 20px 11px 0; border-top: 1px solid var(--line); font-weight: normal; text-align: left; vertical-align: top; }
.adm tbody th { font-family: ${MEDIUM}; }
.adm th.num, .adm td.num { text-align: right; white-space: nowrap; }
.adm tr > :last-child { padding-right: 0; }
.adm .people > li { padding: 14px 0; border-top: 1px solid var(--line); }
.adm .people > li:first-child { padding-top: 0; border-top: 0; }
.adm .under { margin-top: 12px; }
.adm .pager { margin-top: 20px; }

.adm .waits > div { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 0 20px; padding: 10px 0; border-top: 1px solid var(--line); }
.adm .waits > div:first-child { padding-top: 0; border-top: 0; }
.adm .waits dt { font-family: ${MEDIUM}; }

.adm .sum { max-width: 660px; font-size: 18px; line-height: 28px; font-variant-numeric: tabular-nums; }
.adm .sum > div { display: flex; justify-content: space-between; gap: 24px; padding: 7px 0; }
.adm .sum.small { font-size: 16px; line-height: 24px; }
.adm .sum:not(.small) > div:last-child { margin-top: 8px; padding-top: 14px; border-top: 1px solid var(--ink); font-family: ${MEDIUM}; font-size: 22px; }
.adm .plain > li { padding: 5px 0; }

.adm dialog { width: min(480px, calc(100vw - 32px)); padding: 28px; border: 1px solid var(--line); border-radius: ${radius.lg}px; background: var(--bg); color: var(--ink); }
.adm dialog::backdrop { background: rgba(31,27,24,0.55); }
.adm form { display: grid; gap: 16px; }
.adm form h2 { margin: 0; }
.adm form .find { max-width: none; margin-top: 6px; }
.adm form .help { margin-top: 6px; color: var(--muted); font-size: 15px; line-height: 21px; }
.adm form.short { max-width: 460px; }
.adm .sure { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
.adm .sure input { width: 20px; height: 20px; accent-color: var(--fill); }
.adm textarea.find { height: auto; min-height: 92px; padding: 11px 14px; line-height: 24px; resize: vertical; }
.adm form.tell { max-width: 660px; }
.adm .plain.facts > li { padding: 12px 0; border-top: 1px solid var(--line); }
.adm .plain.facts > li:first-child { padding-top: 0; border-top: 0; }
.adm .facts p, .adm .need h3 { overflow-wrap: anywhere; }
.adm .foot { color: var(--muted); font-size: 15px; }

@media (max-width: 699px) {
  .adm .wrap { padding: 0 20px; }
  .adm nav .wrap { min-height: 56px; padding: 0 12px; }
  .adm nav .wrap > :first-child { display: none; }
  .adm nav ul { gap: 0; justify-content: space-between; overflow-x: auto; scrollbar-width: none; }
  .adm nav a, .adm nav li:last-child a { padding: 0 6px; font-size: 14px; }
  .adm nav a[aria-current] { box-shadow: none; text-decoration: underline; text-underline-offset: 6px; text-decoration-color: currentColor; }
  .adm .top { padding: 20px 0 32px; }
  .adm h1 { font-size: 30px; line-height: 36px; letter-spacing: -0.9px; }
  .adm .top p { margin-top: 12px; font-size: 17px; line-height: 26px; }
  .adm .body { gap: 40px; padding-top: 28px; padding-bottom: 56px; }
  .adm .find { max-width: none; }
  .adm .sites > li { grid-template-columns: minmax(0, 1fr); padding: 13px 0; }
  .adm .sites > li.cap { display: none; }
  .adm .sites .answer { display: grid; grid-template-columns: 72px minmax(0, 1fr); }
  .adm .sites:not(.one) .ask { position: static; width: auto; height: auto; clip-path: none; color: var(--muted); }
  .adm .sites.one .answer { display: block; }
  .adm .sites .when { display: inline; }
  .adm .sites h3 a { display: block; padding: 2px 0; }
  .adm .sites .quiet { margin-bottom: 4px; }
  .adm .need .row a, .adm .need .btn.text, .adm .waits .btn.text, .adm .stack .btn.text, .adm summary { min-height: 44px; }
  .adm summary { padding: 10px 0; }
  .adm .people h3 a { display: block; padding: 8px 0 4px; }
  .adm .people > li { padding: 8px 0 14px; }
  .adm .days > li { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .adm .waits > div { grid-template-columns: minmax(0, 1fr); }
  .adm .shot { margin: 0 -20px; }
  .adm .shot > :first-child { border-width: 1px 0; border-radius: 0; }
  .adm figcaption { padding: 0 20px; }
  .adm dialog { padding: 22px; }
}
`
