import { useMemo, useState } from 'react'
import type { Group, RequestItem, Snapshot } from '../types'
import { date, describeSchedule, GROUPS, lawShort, pct, placeLabel, relative } from '../lib/format'
import { Avatar, Card, Chip, Close, CopyButton, cx, Dot, inputClass, Pill, Ring, Search, Spark, StackBar } from './ui'

/** The whole dashboard for one person. Used live (bridge), for a shared link and for a kept snapshot. */
export function PersonView({ snap, mode, toolbar }: { snap: Snapshot; mode: 'live' | 'snapshot'; toolbar?: React.ReactNode }) {
  const { person, totals } = snap
  const [filter, setFilter] = useState<Group | 'all' | 'overdue'>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<RequestItem | null>(null)
  const contacted = totals.sent || 0
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g.id, totals[g.id as keyof typeof totals] as number])), [totals])
  const forOperator = mode === 'live'

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return snap.requests.filter(
      (r) =>
        (filter === 'all' || (filter === 'overdue' ? r.overdue : r.group === filter)) &&
        (!q || r.broker.toLowerCase().includes(q) || r.site.includes(q) || r.ref.includes(q) || r.label.toLowerCase().includes(q)),
    )
  }, [snap.requests, filter, query])

  const prompt = (text: string) => (forOperator ? `For ${person.id} (${person.name}): ${text}` : text)

  return (
    <div className="grid gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-4 rise">
        <Avatar name={person.name} size={52} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight truncate">{person.name}</h1>
          <div className="mt-1 flex flex-wrap gap-2">
            {person.place && <Chip>{placeLabel(person.place)} · {lawShort(person.place)}</Chip>}
            {forOperator && <Chip tone={person.mailbox_ready ? 'good' : 'warn'}>{person.mailbox_ready ? 'Mailbox connected' : 'No mailbox yet'}</Chip>}
            <Chip tone={snap.schedule.cadence === 'off' ? 'neutral' : 'good'}>
              {describeSchedule(snap.schedule)}
              {snap.schedule.next_run ? ` · next ${relative(snap.schedule.next_run)}` : ''}
            </Chip>
            {person.source === 'invite' && <Chip>Signed up themselves</Chip>}
          </div>
        </div>
        {toolbar}
      </div>

      {!person.set_up && (
        <Card className="p-5 border-dashed rise">
          <p className="font-medium">Not set up yet</p>
          <p className="text-sm text-muted mt-1">Ask Claude: “Set up {person.name} with fdb_setup” and give their name, email and where they live.</p>
          <CopyButton className="mt-3" text={prompt('Set up this person with fdb_setup. Ask me for their details.')} label="Copy prompt" />
        </Card>
      )}

      {/* Hero */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)] rise" style={{ animationDelay: '40ms' }}>
        <Card className="p-6 flex items-center gap-6">
          <Ring value={totals.removed} total={contacted}>
            <div>
              <div className="text-3xl font-semibold tabular">{pct(totals.removed, contacted)}%</div>
              <div className="text-xs text-muted">removed</div>
            </div>
          </Ring>
          <div className="grid gap-1.5 text-sm">
            <div className="text-4xl font-semibold tabular leading-none">{totals.removed}</div>
            <div className="text-muted">of {contacted} brokers contacted</div>
            <div className="mt-2 grid gap-1 text-xs text-muted">
              <span><b className="text-ink tabular">{totals.confirmed_deleted}</b> confirmed deleted</span>
              <span><b className="text-ink tabular">{totals.no_record}</b> said they hold nothing</span>
              <span><b className="text-ink tabular">{totals.opted_out}</b> opted out</span>
            </div>
          </div>
        </Card>
        <Card className="p-6 grid gap-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Stat label="Waiting on brokers" value={totals.waiting} group="waiting" sub={totals.overdue ? `${totals.overdue} past deadline` : 'all within deadline'} warn={totals.overdue > 0} onClick={() => setFilter(totals.overdue ? 'overdue' : 'waiting')} />
            <Stat label="Needs you" value={snap.needs_you.length} group="needs_you" sub="forms and decisions" onClick={() => document.getElementById('needs')?.scrollIntoView({ behavior: 'smooth' })} />
            <Stat label="Queued" value={totals.queued} group="queued" sub="written, not sent" onClick={() => setFilter('queued')} />
            <Stat label="To escalate" value={totals.stuck} group="stuck" sub="refused or bounced" onClick={() => setFilter('stuck')} />
          </div>
          <div>
            <StackBar counts={counts} onPick={setFilter} />
            <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {GROUPS.filter((g) => counts[g.id]).map((g) => (
                <span key={g.id} className="inline-flex items-center gap-1.5">
                  <Dot group={g.id} /> {g.label} <span className="tabular text-ink">{counts[g.id]}</span>
                </span>
              ))}
              <span className="ml-auto">{totals.brokers_known.toLocaleString()} brokers on the list</span>
            </div>
          </div>
        </Card>
      </div>

      {/* Needs you */}
      {snap.needs_you.length > 0 && (
        <section id="needs" className="rise" style={{ animationDelay: '80ms' }}>
          <SectionTitle title="Needs you" note={forOperator ? 'Copy a prompt and paste it to Claude.' : 'Steps only a person can do. Your helper will reach out, or ask Claude with these.'} />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {snap.needs_you.slice(0, 9).map((n, i) => (
              <Card key={(n.ref || n.kind) + i} className="p-4 flex flex-col gap-3">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 grid size-8 place-items-center rounded-lg shrink-0" style={{ background: 'color-mix(in oklab, var(--needs) 14%, transparent)', color: 'var(--needs)' }}>
                    <Spark />
                  </span>
                  <div className="min-w-0">
                    <div className="font-medium leading-snug">{n.title}</div>
                    <div className="text-sm text-muted truncate">{n.broker}{n.ref ? ` · ${n.ref}` : ''}</div>
                  </div>
                </div>
                <CopyButton text={prompt(n.prompt)} label="Copy prompt for Claude" className="self-start" />
              </Card>
            ))}
          </div>
          {snap.needs_you.length > 9 && (
            <button onClick={() => setFilter('needs_you')} className="mt-3 text-sm text-accent font-medium hover:underline">
              +{snap.needs_you.length - 9} more in the list below
            </button>
          )}
        </section>
      )}

      {/* Requests */}
      <section className="rise" style={{ animationDelay: '120ms' }}>
        <SectionTitle title="Every request" note={`${snap.requests.length} letters and forms`} />
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
            <div className="relative flex-1 min-w-48">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search brokers, sites or references" className={cx(inputClass, 'pl-9 h-9')} />
            </div>
            <div className="flex flex-wrap gap-1">
              <FilterChip on={filter === 'all'} onClick={() => setFilter('all')}>All</FilterChip>
              {GROUPS.filter((g) => counts[g.id]).map((g) => (
                <FilterChip key={g.id} on={filter === g.id} onClick={() => setFilter(g.id)}>
                  <Dot group={g.id} /> {g.label}
                </FilterChip>
              ))}
              {totals.overdue > 0 && (
                <FilterChip on={filter === 'overdue'} onClick={() => setFilter('overdue')}>
                  <Dot group="stuck" /> Overdue
                </FilterChip>
              )}
            </div>
          </div>
          {shown.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted">Nothing matches.</div>
          ) : (
            <div className="max-h-[640px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface/95 backdrop-blur text-left text-xs text-muted">
                  <tr className="border-b border-line">
                    <th className="font-medium px-4 py-2.5">Broker</th>
                    <th className="font-medium px-4 py-2.5">Status</th>
                    <th className="font-medium px-4 py-2.5 hidden md:table-cell">Sent</th>
                    <th className="font-medium px-4 py-2.5 hidden sm:table-cell">Deadline</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.ref} onClick={() => setOpen(r)} className="border-b border-line last:border-0 hover:bg-sunken cursor-pointer">
                      <td className="px-4 py-3">
                        <div className="font-medium truncate max-w-[18rem]">{r.broker}</div>
                        <div className="text-xs text-faint truncate max-w-[18rem]">{r.site || r.ref}</div>
                      </td>
                      <td className="px-4 py-3">
                        <Pill group={r.group}>{r.label}</Pill>
                      </td>
                      <td className="px-4 py-3 text-muted tabular hidden md:table-cell">{date(r.sent_at)}</td>
                      <td className={cx('px-4 py-3 tabular hidden sm:table-cell', r.overdue ? 'text-stuck font-medium' : 'text-muted')}>
                        {r.group === 'waiting' && r.due_at ? (r.overdue ? `${relative(r.due_at).replace('ago', '')} late` : relative(r.due_at)) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </section>

      {/* Last run */}
      {snap.last_run && (
        <section className="rise">
          <SectionTitle title="Last run" note={`${relative(snap.last_run.at)} · ${snap.last_run.seconds}s`} />
          <Card className="p-4">
            <div className="flex items-center gap-2 text-sm">
              <Chip tone={snap.last_run.ok ? 'good' : 'bad'}>{snap.last_run.ok ? 'Finished' : 'Failed'}</Chip>
              <code className="text-xs text-muted font-mono">{snap.last_run.argv.join(' ')}</code>
            </div>
            {snap.last_run.output && <pre className="mt-3 max-h-56 overflow-auto rounded-xl bg-sunken p-3 text-xs font-mono text-muted whitespace-pre-wrap">{snap.last_run.output}</pre>}
          </Card>
        </section>
      )}

      {open && <RequestDrawer r={open} onClose={() => setOpen(null)} prompt={prompt} />}
    </div>
  )
}

function Stat({ label, value, group, sub, warn, onClick }: { label: string; value: number; group: Group; sub: string; warn?: boolean; onClick?: () => void }) {
  return (
    <button onClick={onClick} className="text-left rounded-xl -m-2 p-2 hover:bg-sunken transition">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Dot group={group} /> {label}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular">{value}</div>
      <div className={cx('text-xs', warn ? 'text-stuck font-medium' : 'text-faint')}>{sub}</div>
    </button>
  )
}

function FilterChip({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cx('inline-flex items-center gap-1.5 rounded-lg px-2.5 h-8 text-xs font-medium transition', on ? 'bg-ink text-bg' : 'text-muted hover:bg-sunken hover:text-ink')}>
      {children}
    </button>
  )
}

export function SectionTitle({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {note && <span className="text-xs text-muted text-right">{note}</span>}
    </div>
  )
}

function RequestDrawer({ r, onClose, prompt }: { r: RequestItem; onClose: () => void; prompt: (t: string) => string }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="slide-in relative h-full w-full max-w-md overflow-auto bg-surface border-l border-line p-6 grid content-start gap-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold leading-snug">{r.broker}</h3>
            <div className="text-sm text-muted">{r.site}</div>
          </div>
          <button onClick={onClose} autoFocus className="rounded-lg p-2 text-muted hover:bg-sunken" aria-label="Close">
            <Close />
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Pill group={r.group}>{r.label}</Pill>
          <Chip>{r.via === 'form' ? 'Web form' : 'Email'}</Chip>
          <Chip>{r.ref}</Chip>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <Info k="Sent" v={date(r.sent_at)} />
          <Info k="Legal deadline" v={r.due_at ? `${date(r.due_at)} (${relative(r.due_at)})` : '—'} warn={r.overdue} />
          <Info k="Reminder sent" v={date(r.reminded_at)} />
          <Info k="Law" v={r.law.toUpperCase() || '—'} />
        </dl>
        <div>
          <h4 className="text-sm font-semibold mb-3">History</h4>
          {r.log.length === 0 ? (
            <p className="text-sm text-muted">Nothing yet.</p>
          ) : (
            <ol className="relative grid gap-4 border-l border-line pl-5 ml-1">
              {r.log.map((e, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[25px] top-1.5 size-2.5 rounded-full border-2 border-surface" style={{ background: i === r.log.length - 1 ? 'var(--accent)' : 'var(--line)' }} />
                  <div className="text-xs text-faint tabular">{e.date}</div>
                  <div className="text-sm">{e.text}</div>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="grid gap-2 border-t border-line pt-5">
          <span className="text-xs text-muted">Ask Claude about this request</span>
          <CopyButton text={prompt(`What is happening with ${r.ref} (${r.broker}), and what should I do next?`)} label="Copy prompt" className="justify-self-start" />
        </div>
      </aside>
    </div>
  )
}

function Info({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-sunken p-3">
      <dt className="text-xs text-muted">{k}</dt>
      <dd className={cx('mt-0.5 font-medium tabular', warn && 'text-stuck')}>{v}</dd>
    </div>
  )
}
