import { useEffect, useState } from 'react'
import { applyTheme, savedTheme, useBridge, type Theme } from './lib/data'
import { href, useRoute } from './lib/router'
import { cx, Moon, Sun } from './components/ui'
import { People } from './pages/People'
import { KeptPerson, LivePerson, SharedPerson } from './pages/Person'
import { Join } from './pages/Join'
import { Connect } from './pages/Connect'

export default function App() {
  const route = useRoute()
  const [theme, setTheme] = useState<Theme>(savedTheme)
  useEffect(() => applyTheme(theme), [theme])
  const [section, arg] = route.path

  // The Join page and shared links are for end users: keep the chrome quiet there.
  const audience = section === 'join' || section === 's' ? 'public' : 'operator'

  let page
  if (section === 'p' && arg) page = <LivePerson id={arg} />
  else if (section === 's' && arg) page = <SharedPerson blob={arg} />
  else if (section === 'k' && arg) page = <KeptPerson id={arg} />
  else if (section === 'join') page = <Join route={route} />
  else if (section === 'connect') page = <Connect />
  else page = <People />

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
          <a href={audience === 'public' ? undefined : href('')} className="flex items-center gap-2 font-semibold mr-4">
            <span className="grid size-7 place-items-center rounded-lg bg-accent text-accent-ink">
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </span>
            Broker Hub
          </a>
          {audience === 'operator' && (
            <nav className="flex items-center gap-1 text-sm">
              <NavLink to="" on={!section || section === 'p' || section === 'k'}>
                People
              </NavLink>
              <NavLink to="join" on={false}>
                Join page
              </NavLink>
              <NavLink to="connect" on={section === 'connect'}>
                Connect
              </NavLink>
            </nav>
          )}
          <div className="ml-auto flex items-center gap-2">
            {audience === 'operator' && <BridgeDot />}
            <button
              onClick={() => setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark')}
              className="rounded-lg p-2 text-muted hover:text-ink hover:bg-sunken"
              aria-label="Toggle dark mode"
            >
              {theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? <Sun /> : <Moon />}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8">{page}</main>
      <footer className="mx-auto max-w-6xl px-4 sm:px-6 pb-10 text-xs text-faint">
        Built on the open-source{' '}
        <a className="underline hover:text-muted" href="https://github.com/gary23w/f-ck_data_brokers" target="_blank" rel="noreferrer">
          fuck_data_brokers
        </a>{' '}
        tool. Progress shown here stays on this device.
      </footer>
    </div>
  )
}

function NavLink({ to, on, children }: { to: string; on: boolean; children: React.ReactNode }) {
  return (
    <a href={href(to)} className={cx('rounded-lg px-3 h-8 inline-flex items-center transition', on ? 'bg-sunken text-ink font-medium' : 'text-muted hover:text-ink')}>
      {children}
    </a>
  )
}

function BridgeDot() {
  const { status } = useBridge<{ ok: boolean }>('/api/health', 15000)
  const color = status === 'online' ? 'var(--removed)' : status === 'checking' ? 'var(--faint)' : 'var(--stuck)'
  return (
    <a href={href('connect')} className="hidden sm:inline-flex items-center gap-2 rounded-full border border-line px-2.5 h-7 text-xs text-muted hover:text-ink">
      <span className="relative flex size-2">
        {status === 'online' && <span className="absolute inset-0 rounded-full animate-ping opacity-60" style={{ background: color }} />}
        <span className="relative size-2 rounded-full" style={{ background: color }} />
      </span>
      {status === 'online' ? 'Hub live' : status === 'checking' ? 'Connecting' : 'Hub offline'}
    </a>
  )
}
