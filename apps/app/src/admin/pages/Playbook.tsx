import type { ReactNode } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import type { AdminPlaybook, PlaybookApproach, PlaybookFact, PlaybookGlance } from '@sepia/contracts'
import { admin } from '../client'
import { approve, Decide, decline } from '../Decide'
import { A, companyAt, Copy, Find, Fold, Page, Section, Trouble, useAdmin } from '../parts'
import { approachSaid, askedOnes, findCompanies, glanceSaid, oldCopy, playbookSaid, waitSays, weakOnes, weakSaid } from '../playbook-say'
import { count, nf } from '../words'

const FEW = 5
/** Names that fit what was typed. More than that are not read. */
const FOUND = 30

/** What do we know about the companies, what is weak, and what waits for the owner? */
export function Playbook() {
  const { q = '' } = useLocalSearchParams<{ q?: string }>()
  const all = useAdmin(['playbook'], () => admin.playbook(), { every: 5 * 60_000 })
  const d = all.data
  if (!d) return <Page title="Playbook" said={null}><Trouble q={all} /></Page>
  if (!d.on) return <Page title="Playbook" said={playbookSaid(d)} />
  const found = findCompanies(d, q)
  return (
    <Page title="Playbook" said={playbookSaid(d)}>
      <Trouble q={all} />
      <Find label="Find a company" value={q} onChange={(v) => router.setParams({ q: v || undefined })} />
      {q ? (
        found.length ? (
          <div>
            <Lines of={found.slice(0, FOUND)} say={glanceSaid} />
            {found.length > FOUND ? <p className="quiet under">{nf(found.length - FOUND)} more. Type more of the name.</p> : null}
          </div>
        ) : (
          <p role="status">No company is called that.</p>
        )
      ) : (
        <Everything d={d} />
      )}
    </Page>
  )
}

function Everything({ d }: { d: AdminPlaybook }) {
  const [weak, asked] = [weakOnes(d), askedOnes(d)]
  const [trial, used] = [d.approaches.filter((a) => a.status === 'trial'), d.approaches.filter((a) => a.status === 'in_use')]
  return (
    <>
      {d.waiting.length ? (
        <Section title="Waits for your word">
          <Few of={d.waiting} each={(f) => <Waiting key={f.id} f={f} name={f.name} />} />
          {d.waitingTotal > d.waiting.length ? <p className="quiet under">{nf(d.waitingTotal - d.waiting.length)} more come up once these are done.</p> : null}
        </Section>
      ) : null}
      {trial.length ? (
        <Section title="A better way, on trial" note="Each goes on or stops by itself, by how requests end. You can decide sooner.">
          <Few of={trial} each={(a) => <Approach key={a.id} a={a} name={a.name} />} />
        </Section>
      ) : null}
      {weak.length ? (
        <Section title="Weak">
          <Lines of={weak.slice(0, FEW)} say={weakSaid} />
          <Rest of={weak} say={weakSaid} />
        </Section>
      ) : null}
      {asked.length ? (
        <Section title="How the others answer">
          <Lines of={asked.slice(0, FEW)} say={glanceSaid} />
          <Rest of={asked} say={glanceSaid} />
        </Section>
      ) : null}
      {used.length ? (
        <Section title="Ways that did better" note="Nine new requests in ten to these companies go this way.">
          <Few of={used} each={(a) => <Approach key={a.id} a={a} name={a.name} />} />
        </Section>
      ) : null}
      {d.forms || d.old.length ? (
        <div className="lines">
          {d.forms ? <p className="text">Code knows the steps of {count(d.forms, 'form')} and sends {d.forms === 1 ? 'it' : 'them'} without AI.</p> : null}
          {d.old.length ? (
            <p className="text">
              {d.old.length === 100 ? 'At least 100 facts are' : `${count(d.old.length, 'fact')} ${d.old.length === 1 ? 'is' : 'are'}`} old and should be read again. <Copy text={oldCopy(d)} label="Copy what to read" />
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function Few<T>({ of, each }: { of: readonly T[]; each: (one: T) => ReactNode }) {
  // Two more are not worth a press.
  const first = of.length <= FEW + 2 ? of : of.slice(0, FEW)
  return (
    <>
      <ul className="needs">{first.map(each)}</ul>
      {first.length < of.length ? (
        <Fold title={`${of.length - first.length} more`}>
          <ul className="needs">{of.slice(first.length).map(each)}</ul>
        </Fold>
      ) : null}
    </>
  )
}

const Lines = ({ of, say }: { of: readonly PlaybookGlance[]; say: (g: PlaybookGlance) => string }) => (
  <ul className="people">
    {of.map((g) => (
      <li key={g.subject}>
        <h3>
          <A to={companyAt(g.subject)}>{g.name}</A>
        </h3>
        <p className="quiet">{say(g)}</p>
      </li>
    ))}
  </ul>
)
const Rest = ({ of, say }: { of: readonly PlaybookGlance[]; say: (g: PlaybookGlance) => string }) =>
  of.length > FEW ? (
    <Fold title={`${of.length - FEW} more`}>
      <Lines of={of.slice(FEW)} say={say} />
    </Fold>
  ) : null

/** Something that counts only once the owner says so. `alone`: on the company's own page. */
export function Waiting({ f, name, alone }: { f: PlaybookFact; name: string; alone?: boolean }) {
  const w = waitSays(f, name, alone)
  return (
    <li className="need">
      <h3>{w.what}</h3>
      <p>
        {w.why} {alone ? null : <A to={companyAt(f.subject)}>What else we know</A>}
      </p>
      <Decide company={f.subject} choices={[approve(f.subject, f.id, w.yes, w.sure), decline(f.subject, f.id, 'No')]} />
    </li>
  )
}

/** What the strategist proposed, why, and how it does. */
export function Approach({ a, name, alone }: { a: PlaybookApproach; name: string; alone?: boolean }) {
  const s = approachSaid(a)
  return (
    <li className="need">
      <h3>{alone ? s.what : <><A to={companyAt(a.subject)}>{name}</A>: {s.what.charAt(0).toLowerCase() + s.what.slice(1)}</>}</h3>
      <p>
        {a.reason} <span className="quiet">{s.rests}</span>
      </p>
      <p>{s.how}</p>
      <Decide company={a.subject} choices={[...(a.status === 'trial' ? [approve(a.subject, a.id, 'Use it from now on', `Nine new requests in ten to ${name} will go this way. It still stops by itself if it does worse.`)] : []), decline(a.subject, a.id, 'Stop it', 'It is not tried there again.')]} />
    </li>
  )
}
