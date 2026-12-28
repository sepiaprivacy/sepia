import { useEffect, useRef, type ReactNode } from 'react'
import { useLocalSearchParams, usePathname } from 'expo-router'
import { LogoMark } from '../components/Logo'
import { useTheme } from '../theme/ThemeProvider'
import { night } from '../theme/tokens'
import { A, Head } from './parts'
import { AdminLog } from './pages/AdminLog'
import { Cases } from './pages/Cases'
import { Customer } from './pages/Customer'
import { Customers } from './pages/Customers'
import { Logs } from './pages/Logs'
import { Money } from './pages/Money'
import { Overview } from './pages/Overview'
import { Site } from './pages/Site'
import { Sites } from './pages/Sites'
import { colours, css } from './style'
import { clock } from './words'

const PAGES = [
  ['', 'Overview'],
  ['sites', 'Sites'],
  ['cases', 'Investigator'],
  ['customers', 'Customers'],
  ['money', 'Money'],
  ['logs', 'Logs'],
  ['admin-log', 'Admin log'],
] as const

function pageFor([first = '', second, ...more]: string[]): ReactNode {
  if (!more.length) {
    if (second) {
      if (first === 'sites') return <Site key={second} id={second} />
      if (first === 'customers') return <Customer key={second} number={second} />
    } else {
      if (first === '') return <Overview />
      if (first === 'sites') return <Sites />
      if (first === 'cases') return <Cases />
      if (first === 'customers') return <Customers />
      if (first === 'money') return <Money />
      if (first === 'logs') return <Logs />
      if (first === 'admin-log') return <AdminLog />
    }
  }
  return <Head title="No such page" note={<A to="/admin">Go to the overview</A>} />
}

/** A page opened from another one starts for a screen reader where it begins, and not at the navigation. */
let opened = false

/** The admin panel (docs/admin.md). Only Entry.web.tsx loads it, after the server let this person in. */
export default function Panel({ signInAgainAt }: { signInAgainAt: number }) {
  const { c } = useTheme()
  const { path } = useLocalSearchParams<{ path?: string | string[] }>()
  const parts = (path === undefined ? [] : Array.isArray(path) ? path : [path]).map(decoded)
  const main = useRef<HTMLElement>(null)
  const at = usePathname()
  useEffect(() => {
    if (opened) main.current?.focus({ preventScroll: true })
    opened = true
    if (main.current) main.current.scrollTop = 0
  }, [at])
  return (
    <div className="adm" style={colours(c)}>
      <style>{css}</style>
      <a className="skip" href="#admin-page" onClick={(e) => (e.preventDefault(), main.current?.focus())}>
        Skip to the page
      </a>
      <nav aria-label="Admin">
        <div className="name">
          <LogoMark size={26} color={night.ink} />
          Sepia admin
        </div>
        <ul>
          {PAGES.map(([p, label]) => (
            <li key={p}>
              <A to={p ? `/admin/${p}` : '/admin'} current={(parts[0] ?? '') === p}>
                {label}
              </A>
            </li>
          ))}
        </ul>
        <p className="until">Sign in again at {clock(signInAgainAt)} UTC</p>
      </nav>
      <main id="admin-page" ref={main} tabIndex={-1}>
        <div className="page">{pageFor(parts)}</div>
      </main>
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
