import { useEffect, useRef } from 'react'
import { admin } from '../client'
import { LettersSwitch } from '../Letters'
import { aiStop, checkedSaid, limitsSaid, needsOf, type Need } from '../needs'
import { A, Copy, Out, Page, Section, Trouble, useAdmin, useOverview } from '../parts'
import { didToday, lettersSaid, todaySaid } from '../say'
import { count } from '../words'

/** Is anything broken, and do I have to do something? */
export function Today() {
  const q = useOverview()
  const sites = useAdmin(['sites'], () => admin.sites(), { every: 5 * 60_000 })
  const o = q.data
  const held = o ? o.letters.state === 'held' : null
  const was = useRef(held)
  useEffect(() => {
    // The button that was pressed is gone now. The headline says what became of it.
    if (was.current !== null && held !== null && was.current !== held) document.querySelector<HTMLElement>('.adm h1')?.focus()
    was.current = held
  }, [held])
  // One answer from both: not half of it first. Without the list of sites the rest is still said.
  if (!o || (!sites.data && !sites.error)) return <Page title="Today" said={null}><Trouble q={q} /></Page>
  const list = sites.data?.sites ?? []
  const needs = needsOf(o, list)
  const letters = lettersSaid(o.letters, o.now)
  // The headline says it on a day without anything worse.
  const limits = limitsSaid(o, needs).filter((l) => l.id !== 'ai_stop' || needs.length || held)
  return (
    <Page title="Today" said={todaySaid({ needs, stop: aiStop(o), letters: o.letters.state, sites: sites.data?.sites ?? null, now: o.now })} actions={held && !o.letters.hold?.environment ? <LettersSwitch held /> : null}>
      <Trouble q={q} />
      <Trouble q={sites} />
      {needs.length === 1 ? (
        <NeedLine n={needs[0]!} alone />
      ) : needs.length ? (
        <Section title="Needs you">
          <ul className="needs">
            {needs.map((n) => (
              <li key={n.id}>
                <NeedLine n={n} />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <div className="lines">
        {held ? <p className="text">{letters}</p> : null}
        <p className="text">{didToday(o, list, o.now)}</p>
        {limits.map((l) => (
          <p key={l.id} className="text">
            {l.text} {l.to ? <A to={l.to}>See who</A> : null}
          </p>
        ))}
        {o.playbook.waiting ? (
          <p className="text">
            When you have time: {count(o.playbook.waiting, 'thing')} we learned about companies {o.playbook.waiting === 1 ? 'waits' : 'wait'} for your word. <A to="/admin/playbook">Have a look</A>
          </p>
        ) : null}
        {!held && letters ? <p className="text">{letters}</p> : null}
        <p className="text quiet">{checkedSaid(o)}</p>
      </div>
      {held ? null : (
        <div className="quiet">
          <LettersSwitch held={false} />
        </div>
      )}
    </Page>
  )
}

/** `alone`: the headline has said what happened. */
function NeedLine({ n, alone }: { n: Need; alone?: boolean }) {
  return (
    <div className={alone ? 'need lines' : 'need'}>
      {alone ? null : <h3 className={n.calm ? undefined : 'bad'}>{n.what}</h3>}
      <p className={alone ? 'text' : undefined}>{n.why}</p>
      <div className="row">{!n.go ? <Copy text={n.details} label="Copy the fix instructions" /> : n.go.to.startsWith('/') ? <A to={n.go.to} className="act">{n.go.label}</A> : <Out href={n.go.to}>{n.go.label}</Out>}</div>
    </div>
  )
}
