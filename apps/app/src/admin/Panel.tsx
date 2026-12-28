import { useEffect, useRef, type ReactNode } from 'react'
import { useLocalSearchParams, usePathname } from 'expo-router'
import { LogoMark } from '../components/Logo'
import { config } from '../lib/config'
import { useTheme } from '../theme/ThemeProvider'
import { night } from '../theme/tokens'
import { mockScene, SCENES } from './client'
import { A, Page } from './parts'
import { Activity } from './pages/Activity'
import { Customer } from './pages/Customer'
import { Customers } from './pages/Customers'
import { Company } from './pages/Company'
import { Money } from './pages/Money'
import { Playbook } from './pages/Playbook'
import { Site } from './pages/Site'
import { Sites } from './pages/Sites'
import { Today } from './pages/Today'
import { colours, css } from './style'
import { clock, count } from './words'

const PAGES = [
  ['', 'Today'],
  ['sites', 'Sites'],
  ['playbook', 'Playbook'],
  ['customers', 'Customers'],
  ['money', 'Money'],
  ['activity', 'Activity'],
] as const

function pageFor([first = '', second, ...more]: string[]): ReactNode {
  if (!more.length) {
    if (second) {
      if (first === 'sites') return <Site key={second} id={second} />
      if (first === 'playbook') return <Company key={second} id={second} />
      if (first === 'customers') return <Customer key={second} number={second} />
    } else {
      if (first === '') return <Today />
      if (first === 'sites') return <Sites />
      if (first === 'playbook') return <Playbook />
      if (first === 'customers') return <Customers />
      if (first === 'money') return <Money />
      if (first === 'activity') return <Activity />
    }
  }
  return (
    <Page title="No such page" said={{ lead: 'There is no such page.', more: '' }}>
      <p>
        <A to="/admin">Go to today</A>
      </p>
    </Page>
  )
}

/** A page opened from another one starts for a screen reader where it begins, and not at the navigation. */
let opened = false
const SOON = 60 * 60_000

/** The admin panel (docs/admin.md). Only Entry.web.tsx loads it, after the server let this person in. */
export default function Panel({ signInAgainAt }: { signInAgainAt: number }) {
  const { c } = useTheme()
  const { path } = useLocalSearchParams<{ path?: string | string[] }>()
  const parts = (path === undefined ? [] : Array.isArray(path) ? path : [path]).map(decoded)
  const all = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLElement>(null)
  const at = usePathname()
  useEffect(() => {
    if (opened) main.current?.focus({ preventScroll: true })
    opened = true
    if (all.current) all.current.scrollTop = 0
  }, [at])
  const left = signInAgainAt - Date.now()
  return (
    <div className="adm" style={colours(c)} ref={all}>
      <style>{css}</style>
      <a className="skip" href="#admin-page" onClick={(e) => (e.preventDefault(), main.current?.focus())}>
        Skip to the page
      </a>
      <nav aria-label="Admin">
        <div className="wrap">
          <LogoMark size={28} color={night.ink} />
          <ul>
            {PAGES.map(([p, label]) => (
              <li key={p}>
                <A to={p ? `/admin/${p}` : '/admin'} current={(parts[0] ?? '') === p}>
                  {label}
                </A>
              </li>
            ))}
          </ul>
        </div>
      </nav>
      <main id="admin-page" ref={main} tabIndex={-1}>
        {pageFor(parts)}
      </main>
      {left < SOON ? <p className="wrap foot">You sign in again at {clock(signInAgainAt)}, in {count(Math.max(1, Math.round(left / 60_000)), 'minute')}.</p> : null}
      {config.mock ? (
        <p className="wrap foot" data-mock>
          Made-up data: {SCENES.map((s, i) => <span key={s}>{i ? ', ' : ''}{s === mockScene() ? s : <a href={`?scene=${s}`}>{s}</a>}</span>)}
        </p>
      ) : null}
    </div>
  )
}

/** The router leaves "%3A" in a part of the path in some versions and not in others. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
