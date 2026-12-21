import { useRef, useState } from 'react'
import { forgetSnapshot, keepSnapshot, keptSnapshots, parseSnapshotFile, usePeople, type Kept } from '../lib/data'
import { date, describeSchedule, pct, placeLabel, relative } from '../lib/format'
import { href } from '../lib/router'
import { Arrow, Avatar, Button, Card, Chip, CopyButton, Link, Plus, StackBar, Upload } from '../components/ui'
import { SectionTitle } from '../components/PersonView'

export function People() {
  const { data, status } = usePeople()
  const [kept, setKept] = useState<Kept[]>(keptSnapshots)
  const people = data?.people ?? []

  return (
    <div className="grid gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4 rise">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">People</h1>
          <p className="text-muted mt-1">
            {status === 'online' ? `${people.length} ${people.length === 1 ? 'person' : 'people'} on this computer. Live from your hub, never uploaded.` : 'Progress you can see here never leaves this device.'}
          </p>
        </div>
        <div className="flex gap-2">
          <a href={href('join')}>
            <Button variant="quiet">
              <Link /> Invite someone
            </Button>
          </a>
          {status === 'online' && (
            <CopyButton variant="primary" text={'Add a new person to brokerhub. Ask me for their name and how they agreed, then set them up with fdb_setup.'} label="Add person (prompt)" />
          )}
        </div>
      </div>

      {status === 'online' && people.length === 0 && (
        <Card className="p-10 text-center rise">
          <p className="font-medium">Nobody on the list yet</p>
          <p className="text-sm text-muted mt-1">Start with yourself. Tell Claude: “Add me to brokerhub and set me up.”</p>
        </Card>
      )}

      {status === 'online' && people.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {people.map((p, i) => {
            const t = p.totals
            return (
              <a key={p.person.id} href={href('p/' + p.person.id)} className="group rise" style={{ animationDelay: `${i * 40}ms` }}>
                <Card className="p-5 h-full grid gap-4 transition group-hover:border-[color-mix(in_oklab,var(--accent)_40%,var(--line))] group-hover:shadow-[0_6px_24px_-12px_rgba(0,0,0,.18)]">
                  <div className="flex items-center gap-3">
                    <Avatar name={p.person.name} />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold truncate">{p.person.name}</div>
                      <div className="text-xs text-muted truncate">{p.person.place ? placeLabel(p.person.place) : 'Not set up'}</div>
                    </div>
                    <Arrow className="text-faint group-hover:text-accent group-hover:translate-x-0.5 transition" />
                  </div>
                  <div className="flex items-end justify-between">
                    <div>
                      <div className="text-3xl font-semibold tabular leading-none">{t.removed}</div>
                      <div className="text-xs text-muted mt-1">removed of {t.sent} contacted</div>
                    </div>
                    <div className="text-right text-sm font-medium tabular text-removed">{pct(t.removed, t.sent)}%</div>
                  </div>
                  <StackBar counts={{ removed: t.removed, waiting: t.waiting, needs_you: t.needs_you, queued: t.queued, stuck: t.stuck, off: t.off }} height={8} />
                  <div className="flex flex-wrap gap-1.5">
                    {p.needs_you_count > 0 && <Chip tone="warn">{p.needs_you_count} need you</Chip>}
                    {t.overdue > 0 && <Chip tone="bad">{t.overdue} overdue</Chip>}
                    {!p.person.mailbox_ready && <Chip tone="warn">No mailbox</Chip>}
                    <Chip tone={p.schedule.cadence === 'off' ? 'neutral' : 'good'}>
                      {p.schedule.cadence === 'off' ? 'Manual' : describeSchedule(p.schedule).replace('Every ', '')}
                    </Chip>
                  </div>
                </Card>
              </a>
            )
          })}
        </div>
      )}

      {status === 'offline' && <Offline />}

      <KeptList kept={kept} setKept={setKept} />
    </div>
  )
}

function Offline() {
  return (
    <Card className="p-6 sm:p-8 grid gap-6 lg:grid-cols-2 rise">
      <div>
        <Chip tone="warn">Hub not connected</Chip>
        <h2 className="text-xl font-semibold mt-3">Connect the hub on this computer</h2>
        <p className="text-sm text-muted mt-2 leading-relaxed">
          The dashboard reads progress straight from Broker Hub running on this machine, over a private local connection. Nothing is sent to this website.
        </p>
        <a href={href('connect')} className="inline-flex mt-4">
          <Button variant="primary">
            How to connect <Arrow />
          </Button>
        </a>
      </div>
      <div className="rounded-xl bg-sunken p-4 text-sm grid gap-2">
        <span className="text-muted">In a terminal, once:</span>
        <code className="font-mono text-xs bg-surface border border-line rounded-lg p-3 break-all">brokerhub serve --install</code>
        <span className="text-muted mt-2">Got a link or file from your helper instead? Open the link, or drop the file below.</span>
      </div>
    </Card>
  )
}

function KeptList({ kept, setKept }: { kept: Kept[]; setKept: (k: Kept[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const take = async (file?: File) => {
    if (!file) return
    try {
      keepSnapshot(parseSnapshotFile(await file.text()))
      setKept(keptSnapshots())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section>
      <SectionTitle title="Saved on this device" note="Snapshots from links or files. Stored only in this browser." />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {kept.map((k) => (
          <Card key={k.id} className="p-4 flex items-center gap-3">
            <Avatar name={k.name} size={36} />
            <a href={href('k/' + k.id)} className="min-w-0 flex-1">
              <div className="font-medium truncate">{k.name}</div>
              <div className="text-xs text-muted">Snapshot from {date(k.generated_at)} · {relative(k.generated_at)}</div>
            </a>
            <Button
              variant="ghost"
              className="h-8 px-2 text-xs"
              onClick={() => {
                forgetSnapshot(k.id)
                setKept(keptSnapshots())
              }}
            >
              Forget
            </Button>
          </Card>
        ))}
        <button
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            take(e.dataTransfer.files[0])
          }}
          className={`rounded-2xl border-2 border-dashed p-4 text-sm flex items-center justify-center gap-2 transition min-h-[76px] ${dragging ? 'border-accent text-accent bg-sunken' : 'border-line text-muted hover:text-ink hover:border-faint'}`}
        >
          {kept.length ? <Plus /> : <Upload />} Open a snapshot file
        </button>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={(e) => take(e.target.files?.[0])} />
      </div>
      {error && <p className="text-sm text-stuck mt-2">{error}</p>}
    </section>
  )
}
