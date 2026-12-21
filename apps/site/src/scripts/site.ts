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
const app = document.querySelector<HTMLElement>('[data-app]')
const globe = document.querySelector<HTMLCanvasElement>('canvas[data-globe]')

if (hero) import('./hero').then((m) => m.hero(hero))
if (steps || letter || app || globe) {
  import('./scenes').then((m) => {
    if (steps) m.steps(steps)
    if (letter) m.letter(letter)
    if (app) m.feed(app)
    if (globe) m.emptyGlobe(globe)
  })
}

// The mobile menu is a <details>; close it after following a link or pressing Escape.
const menu = document.querySelector<HTMLDetailsElement>('[data-menu]')
menu?.addEventListener('click', (e) => { if ((e.target as Element).closest('a')) menu.open = false })
addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu?.open) menu.open = false })
