// Entry point for every page. Smooth scrolling and the paper/ink edges everywhere; the home page's scenes load only
// where their markup exists.

import { start } from './engine'
import { edges } from './edge'
import { fields } from './field'

start()
edges()
fields()

const hero = document.querySelector<HTMLElement>('[data-hero]')
const steps = document.querySelector<HTMLElement>('[data-steps]')
const letter = document.querySelector<HTMLElement>('[data-letter]')
const globe = document.querySelector<HTMLCanvasElement>('canvas[data-globe]')

if (hero) import('./hero').then((m) => m.hero(hero))
if (steps || letter || globe) {
  import('./scenes').then((m) => {
    if (steps) m.steps(steps)
    if (letter) m.letter(letter)
    if (globe) m.emptyGlobe(globe)
  })
}

// Opened from the phone app (layouts/Base.astro): the next page of ours is shown the same way.
if (document.documentElement.classList.contains('in-app')) {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('main a[href^="/"]')) {
    const to = new URL(a.href)
    // The terms name the pricing page. In the app it stays a word: its buttons lead to another checkout.
    if (to.pathname === '/pricing') {
      a.removeAttribute('href')
      continue
    }
    to.searchParams.set('app', '1')
    a.href = to.href
  }
}

// The mobile menu is a <details>; close it after following a link or pressing Escape.
const menu = document.querySelector<HTMLDetailsElement>('[data-menu]')
menu?.addEventListener('click', (e) => { if ((e.target as Element).closest('a')) menu.open = false })
addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu?.open) menu.open = false })
