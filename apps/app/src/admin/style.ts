import type { CSSProperties } from 'react'
import { faceOf, fonts, night, radius, type Palette } from '../theme/tokens'

/** The app's colours, for the rules below. */
export const colours = (c: Palette): CSSProperties =>
  ({ '--ink': c.ink, '--muted': c.muted, '--bg': c.bg, '--sunken': c.sunken, '--line': c.line, '--line-strong': c.lineStrong, '--accent': c.brand, '--danger': c.danger, '--bar': c.group.waiting }) as CSSProperties

/** The panel's own look: the app's type and hairlines, set closer together. Only pages of the panel load it. */
export const css = `
.adm { display: flex; flex: 1; min-width: 0; height: 100%; background: var(--bg); color: var(--ink); font: 14px/20px ${faceOf(fonts.regular, true)}; }
.adm *, .adm *::before { box-sizing: border-box; }
.adm h1, .adm h2, .adm h3, .adm p, .adm dl, .adm dd, .adm ul { margin: 0; padding: 0; font-weight: normal; }
.adm h1 { font: 28px/32px ${faceOf(fonts.medium, true)}; letter-spacing: -0.7px; overflow-wrap: anywhere; }
.adm h2 { font: 17px/24px ${faceOf(fonts.medium, true)}; letter-spacing: -0.2px; }
.adm h3 { font: 14px/20px ${faceOf(fonts.medium, true)}; }
.adm ul { list-style: none; }
.adm a { color: inherit; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.adm a:hover { text-decoration-color: currentColor; }
.adm .quiet { color: var(--muted); }
.adm .small { font-size: 13px; line-height: 19px; }
.adm .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.adm .bad { color: var(--danger); }
.adm .unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.adm .skip { position: absolute; z-index: 2; left: 8px; top: -60px; padding: 10px 14px; background: var(--bg); color: var(--ink); }
.adm .skip:focus { top: 8px; }

.adm nav { width: 184px; flex: none; display: flex; flex-direction: column; gap: 24px; padding: 28px 12px 20px; background: ${night.bg}; color: ${night.ink}; border-right: 1px solid ${night.line}; }
.adm nav .name { display: flex; align-items: center; gap: 10px; padding: 0 12px; font-family: ${faceOf(fonts.medium, true)}; }
.adm nav ul { display: grid; gap: 2px; }
.adm nav li a { display: flex; align-items: center; min-height: 36px; padding: 0 12px; border-radius: ${radius.md}px; color: ${night.muted}; text-decoration: none; }
.adm nav li a:hover { background: rgba(241,238,231,0.05); }
.adm nav li a[aria-current] { background: rgba(241,238,231,0.1); color: ${night.ink}; }
.adm nav a:focus-visible { outline-color: ${night.brand}; outline-offset: -2px; }
.adm nav .until { margin-top: auto; padding: 0 12px; color: ${night.muted}; font-size: 13px; line-height: 19px; }

.adm main { flex: 1; min-width: 0; overflow-y: auto; outline: none; }
.adm .page { max-width: 1320px; padding: 28px 32px 64px; display: grid; gap: 24px; grid-template-columns: minmax(0, 1fr); align-content: start; }
.adm .head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 12px 24px; }
.adm .head p { margin-top: 4px; }
.adm .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.adm .part { border-top: 1px solid var(--line); padding-top: 12px; display: grid; gap: 10px; grid-template-columns: minmax(0, 1fr); align-content: start; }
.adm .part-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 16px; }
.adm .cols { display: grid; gap: 24px 40px; grid-template-columns: minmax(0, 1fr); align-items: start; }
.adm .cols > div { display: grid; gap: 24px; grid-template-columns: minmax(0, 1fr); }

.adm .cols > .counts { gap: 2px; }

.adm .table { overflow-x: auto; }
.adm table { width: 100%; border-collapse: collapse; }
.adm thead th { padding: 4px 16px 6px 0; border-bottom: 1px solid var(--line-strong); color: var(--muted); font-weight: normal; font-size: 13px; line-height: 18px; text-align: left; vertical-align: bottom; white-space: nowrap; }
.adm tbody th, .adm tbody td { padding: 7px 16px 7px 0; border-bottom: 1px solid var(--line); text-align: left; font-weight: normal; vertical-align: top; }
.adm tr > :last-child { padding-right: 4px; }
.adm tbody th { font-family: ${faceOf(fonts.medium, true)}; }
.adm tbody th .quiet, .adm tbody th time { font-family: ${faceOf(fonts.regular, true)}; }
.adm tbody tr:hover > * { background: var(--sunken); }
.adm th.num, .adm td.num { text-align: right; }

.adm .stack > li { padding: 12px 0; border-bottom: 1px solid var(--line); display: grid; gap: 4px; }
.adm .stack > li:first-child { border-top: 1px solid var(--line); }
.adm .stack-name { font-family: ${faceOf(fonts.medium, true)}; font-size: 16px; line-height: 22px; overflow-wrap: anywhere; }
.adm .stack-name a { display: inline-block; padding: 3px 0; }
.adm .stack-name .quiet { font-family: ${faceOf(fonts.regular, true)}; font-size: 13px; }
.adm .stack dl { display: flex; flex-wrap: wrap; gap: 2px 18px; }
.adm .stack dl > div { display: flex; gap: 6px; max-width: 100%; }
.adm .stack dl dt { flex: none; }
.adm .facts > div { display: grid; grid-template-columns: 124px minmax(0, 1fr); gap: 12px; }
.adm dt { color: var(--muted); }
.adm dd { overflow-wrap: anywhere; }
.adm .facts > div { padding: 6px 0; border-bottom: 1px solid var(--line); }
.adm .facts > div:last-child { border-bottom: 0; }

.adm .figures { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 12px 20px; }
.adm .figures > div { display: flex; flex-direction: column-reverse; justify-content: flex-end; }
.adm .figures dd { font: 24px/30px ${faceOf(fonts.medium, true)}; letter-spacing: -0.5px; font-variant-numeric: tabular-nums; }

.adm .bar { height: 6px; margin-top: 6px; border-radius: 2px; background: var(--line); overflow: hidden; }
.adm .bar > div { height: 100%; background: var(--bar); }
.adm .bar > div[data-full] { background: var(--danger); }

.adm .filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 12px; }
.adm .field { display: grid; gap: 4px; min-width: 0; }
.adm .field > span { color: var(--muted); font-size: 13px; line-height: 18px; }
.adm .field input, .adm .field select { width: 100%; min-width: 132px; max-width: 240px; height: 38px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: ${radius.md}px; background: var(--bg); color: var(--ink); font: 14px ${faceOf(fonts.regular, true)}; }
.adm .field input:focus-visible, .adm .field select:focus-visible { outline-offset: -1px; }
.adm .states { display: flex; flex-wrap: wrap; gap: 6px; }
.adm .states button { min-height: 36px; padding: 0 12px; border: 1px solid var(--line); border-radius: ${radius.sm}px; background: transparent; color: var(--ink); font: 14px ${faceOf(fonts.regular, true)}; cursor: pointer; }
.adm .states button:hover { background: var(--sunken); }
.adm .states button[aria-pressed="true"] { background: var(--ink); border-color: var(--ink); color: var(--bg); }
.adm .states b { font-weight: normal; font-variant-numeric: tabular-nums; margin-left: 6px; opacity: 0.8; }

.adm .state { padding-top: 2px; }
.adm .live > * { margin-top: 10px; }
.adm .list { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }

.adm .alerts > li { padding: 8px 0; border-bottom: 1px solid var(--line); }
.adm .alerts > li:last-child { border-bottom: 0; }
.adm .alerts strong { font-family: ${faceOf(fonts.medium, true)}; font-weight: normal; }

@media (min-width: 1200px) {
  .adm .cols { grid-template-columns: minmax(0, 1.9fr) minmax(0, 1fr); }
  .adm .cols.even { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
}
@media (max-width: 899px) {
  .adm { flex-direction: column; }
  .adm nav { width: auto; gap: 8px; padding: 12px 10px 8px; border-right: 0; }
  .adm nav ul { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .adm nav li a { min-height: 40px; justify-content: center; padding: 0 4px; }
  .adm nav .until { display: none; }
  .adm nav .name { padding: 0 6px; }
  .adm .page { padding: 20px 16px 48px; }
  .adm h1 { font-size: 26px; line-height: 30px; }
  .adm .field { flex: 1 1 140px; }
  .adm .field input, .adm .field select { max-width: none; height: 44px; font-size: 16px; }
  .adm .states button { min-height: 44px; }
  .adm .stack dd a { display: inline-block; min-width: 24px; padding: 2px 4px; margin: -2px -4px; }
}
`
