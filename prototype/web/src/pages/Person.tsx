import { useEffect, useState } from 'react'
import type { Snapshot } from '../types'
import { decodeShare, keepSnapshot, keptSnapshots, usePerson } from '../lib/data'
import { date, relative } from '../lib/format'
import { href } from '../lib/router'
import { Back, Button, Card, Check, Chip, CopyButton, Refresh, Shield } from '../components/ui'
import { PersonView } from '../components/PersonView'

function BackLink() {
  return (
    <a href={href('')} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink mb-5">
      <Back /> People
    </a>
  )
}

/** Live, from the hub's bridge. */
export function LivePerson({ id }: { id: string }) {
  const { data, status, error, updated, reload } = usePerson(id)
  if (!data)
    return (
      <>
        <BackLink />
        {status === 'checking' ? <Skeleton /> : <Card className="p-8 text-center text-sm text-muted">{error || 'Could not reach the hub.'}</Card>}
      </>
    )
  return (
    <>
      <BackLink />
      <PersonView
        snap={data}
        mode="live"
        toolbar={
          <div className="flex items-center gap-2">
            <span className="text-xs text-faint hidden sm:inline">{status === 'online' ? `Live · updated ${relative(updated / 1000)}` : 'Offline: showing last data'}</span>
            <Button variant="ghost" onClick={reload} aria-label="Refresh">
              <Refresh />
            </Button>
            <CopyButton text={`Make a share link for ${data.person.id} with hub_dashboard share yes.`} label="Share (prompt)" />
          </div>
        }
      />
    </>
  )
}

/** A snapshot carried in the link's #fragment. */
export function SharedPerson({ blob }: { blob: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    decodeShare(blob).then(setSnap, (e) => setError(e instanceof Error ? e.message : String(e)))
  }, [blob])
  if (error) return <Card className="p-8 text-center text-sm text-muted">{error}</Card>
  if (!snap) return <Skeleton />
  return <SnapshotPage snap={snap} fromLink />
}

/** A snapshot kept in this browser. */
export function KeptPerson({ id }: { id: string }) {
  const kept = keptSnapshots().find((k) => k.id === id)
  if (!kept) return <Card className="p-8 text-center text-sm text-muted">That snapshot is not saved on this device.</Card>
  return (
    <>
      <BackLink />
      <SnapshotPage snap={kept.snap} />
    </>
  )
}

function SnapshotPage({ snap, fromLink }: { snap: Snapshot; fromLink?: boolean }) {
  const [saved, setSaved] = useState(() => keptSnapshots().some((k) => k.id === snap.person.id && k.generated_at >= snap.generated_at))
  return (
    <div className="grid gap-6">
      <Card className="p-4 flex flex-wrap items-center gap-3 rise" style={{ background: 'color-mix(in oklab, var(--accent) 6%, var(--surface))' }}>
        <Shield className="text-accent size-5" />
        <div className="flex-1 min-w-56 text-sm">
          <span className="font-medium">Snapshot from {date(snap.generated_at)}</span>
          <span className="text-muted"> ({relative(snap.generated_at)}). {fromLink ? 'The data is inside the link itself, so this website never received it.' : 'Stored only in this browser.'}</span>
        </div>
        {fromLink &&
          (saved ? (
            <Chip tone="good">
              <Check className="size-3" /> Saved on this device
            </Chip>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                keepSnapshot(snap)
                setSaved(true)
              }}
            >
              Keep on this device
            </Button>
          ))}
      </Card>
      <PersonView snap={snap} mode="snapshot" />
    </div>
  )
}

function Skeleton() {
  return (
    <div className="grid gap-4 animate-pulse">
      <div className="h-14 w-72 rounded-xl bg-sunken" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="h-44 rounded-2xl bg-sunken" />
        <div className="h-44 rounded-2xl bg-sunken lg:col-span-2" />
      </div>
      <div className="h-96 rounded-2xl bg-sunken" />
    </div>
  )
}
