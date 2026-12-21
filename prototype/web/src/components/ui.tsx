import { useState, type ReactNode } from 'react'
import type { Group } from '../types'
import { GROUP_COLOR, GROUPS, initials } from '../lib/format'

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

export function Card({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx('rounded-2xl border border-line bg-surface', className)} {...rest}>
      {children}
    </div>
  )
}

export function Button({ children, variant = 'quiet', className, ...rest }: { variant?: 'primary' | 'quiet' | 'ghost' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-xl px-3.5 h-9 text-sm font-medium transition active:scale-[.98] disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        variant === 'primary' && 'bg-accent text-accent-ink hover:brightness-110',
        variant === 'quiet' && 'border border-line bg-surface hover:bg-sunken text-ink',
        variant === 'ghost' && 'text-muted hover:text-ink hover:bg-sunken',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

export function CopyButton({ text, label = 'Copy', done = 'Copied', className, variant = 'quiet' }: { text: string; label?: string; done?: string; className?: string; variant?: 'primary' | 'quiet' | 'ghost' }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant={variant}
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          const area = document.createElement('textarea')
          area.value = text
          document.body.appendChild(area)
          area.select()
          document.execCommand('copy')
          area.remove()
        }
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      }}
    >
      {copied ? <Check /> : <CopyIcon />}
      {copied ? done : label}
    </Button>
  )
}

export function Dot({ group, className }: { group: Group; className?: string }) {
  return <span className={cx('inline-block size-2 rounded-full shrink-0', className)} style={{ background: GROUP_COLOR[group] }} />
}

export function Pill({ group, children }: { group: Group; children: ReactNode }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap"
      style={{ color: GROUP_COLOR[group], background: `color-mix(in oklab, ${GROUP_COLOR[group]} 12%, transparent)` }}
    >
      <Dot group={group} />
      {typeof children === 'string' ? children.charAt(0).toUpperCase() + children.slice(1) : children}
    </span>
  )
}

export function Chip({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const color = { neutral: 'var(--muted)', good: 'var(--removed)', warn: 'var(--needs)', bad: 'var(--stuck)' }[tone]
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 h-7 text-xs font-medium text-muted bg-surface whitespace-nowrap">
      <span className="size-1.5 rounded-full" style={{ background: color }} />
      {children}
    </span>
  )
}

/** Progress ring: share of contacted brokers that are now removed. */
export function Ring({ value, total, size = 140, stroke = 12, children }: { value: number; total: number; size?: number; stroke?: number; children?: ReactNode }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const share = total ? Math.min(1, value / total) : 0
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--sunken)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--removed)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - share)}
          style={{ transition: 'stroke-dashoffset .8s cubic-bezier(.2,.7,.2,1)' }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  )
}

/** One bar split by group, in the dashboard's fixed group order. */
export function StackBar({ counts, height = 10, onPick }: { counts: Partial<Record<Group, number>>; height?: number; onPick?: (g: Group) => void }) {
  const total = GROUPS.reduce((n, g) => n + (counts[g.id] || 0), 0)
  if (!total) return <div className="rounded-full bg-sunken" style={{ height }} />
  return (
    <div className="flex w-full gap-0.5 overflow-hidden rounded-full" style={{ height }}>
      {GROUPS.filter((g) => counts[g.id]).map((g) => (
        <button
          key={g.id}
          title={`${g.label}: ${counts[g.id]}`}
          onClick={() => onPick?.(g.id)}
          className={cx('h-full transition-[flex-grow] duration-700', onPick && 'hover:brightness-110 cursor-pointer')}
          style={{ flexGrow: counts[g.id], background: GROUP_COLOR[g.id] }}
        />
      ))}
    </div>
  )
}

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) % 360
  return (
    <span
      className="grid place-items-center rounded-full font-semibold shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `oklch(0.92 0.05 ${hash})`, color: `oklch(0.38 0.08 ${hash})` }}
    >
      {initials(name)}
    </span>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  )
}

export const inputClass =
  'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink placeholder:text-faint outline-none focus:border-accent focus:ring-3 focus:ring-[color-mix(in_oklab,var(--accent)_20%,transparent)] transition'

// ---- icons (inline, 16px) ----
const I = ({ d, className }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" className={cx('size-4 shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
)
export const Check = (p: { className?: string }) => <I {...p} d="M5 12.5l4.5 4.5L19 7.5" />
export const CopyIcon = (p: { className?: string }) => <I {...p} d="M9 9h10v10H9zM5 15V5h10" />
export const Arrow = (p: { className?: string }) => <I {...p} d="M5 12h14M13 6l6 6-6 6" />
export const Back = (p: { className?: string }) => <I {...p} d="M19 12H5M11 6l-6 6 6 6" />
export const Search = (p: { className?: string }) => <I {...p} d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
export const Clock = (p: { className?: string }) => <I {...p} d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" />
export const Mail = (p: { className?: string }) => <I {...p} d="M3 6h18v12H3zM3 7l9 6 9-6" />
export const Plus = (p: { className?: string }) => <I {...p} d="M12 5v14M5 12h14" />
export const Close = (p: { className?: string }) => <I {...p} d="M6 6l12 12M18 6L6 18" />
export const Shield = (p: { className?: string }) => <I {...p} d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" />
export const Spark = (p: { className?: string }) => <I {...p} d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" />
export const Upload = (p: { className?: string }) => <I {...p} d="M12 16V4M6 10l6-6 6 6M4 20h16" />
export const Refresh = (p: { className?: string }) => <I {...p} d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
export const Moon = (p: { className?: string }) => <I {...p} d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />
export const Sun = (p: { className?: string }) => <I {...p} d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" />
export const Link = (p: { className?: string }) => <I {...p} d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
