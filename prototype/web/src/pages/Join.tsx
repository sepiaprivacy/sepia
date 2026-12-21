import { useMemo, useState } from 'react'
import places from '../data/places.json'
import { encodeInvite } from '../lib/data'
import type { Route } from '../lib/router'
import { Arrow, Button, Card, Check, CopyButton, cx, Field, inputClass, Mail, Shield } from '../components/ui'

const US = places.filter((p) => p.us).sort((a, b) => a.label.localeCompare(b.label))
const WORLD = places.filter((p) => !p.us).sort((a, b) => a.label.localeCompare(b.label))

export function Join({ route }: { route: Route }) {
  const helper = route.query.get('from') || ''
  const helperEmail = route.query.get('to') || ''
  const [mode, setMode] = useState<'helper' | 'self'>(helper || helperEmail ? 'helper' : 'helper')
  const [form, setForm] = useState({ name: '', email: '', email2: '', reply_only: false, city: '', region: '', country: '', place: '' })
  const [agree, setAgree] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const who = helper || 'my helper'

  const consentText = `I ask ${who} to send data broker deletion and opt-out requests in my name, using the details below and an email address I control. I can withdraw this at any time.`
  const valid = form.name.trim() && /.+@.+\..+/.test(form.email) && form.place && agree
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value })

  const mailto = useMemo(() => {
    if (!code || !helperEmail) return ''
    return `mailto:${encodeURIComponent(helperEmail)}?subject=${encodeURIComponent('Broker Hub sign-up: ' + form.name)}&body=${encodeURIComponent(`Hi ${helper || ''},\n\nHere is my Broker Hub sign-up code:\n\n${code}\n\nThanks!`)}`
  }, [code, helperEmail, helper, form.name])

  return (
    <div className="mx-auto max-w-2xl grid gap-6">
      <div className="rise">
        <h1 className="text-3xl font-semibold tracking-tight">Get yourself off data broker lists</h1>
        <p className="text-muted mt-2 leading-relaxed">
          Hundreds of companies buy and sell your name, address, phone number and relatives. Privacy laws let you make them delete it. This sends the legal requests for you, follows up when they stall and
          tracks every reply.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-sunken rise" role="tablist">
        {(['helper', 'self'] as const).map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={cx('rounded-xl h-10 text-sm font-medium transition', mode === m ? 'bg-surface shadow-sm' : 'text-muted hover:text-ink')}>
            {m === 'helper' ? (helper ? `${helper} runs it for me` : 'Someone runs it for me') : 'I run it myself'}
          </button>
        ))}
      </div>

      {mode === 'self' ? (
        <SelfHost />
      ) : code ? (
        <Card className="p-6 grid gap-4 rise">
          <div className="flex items-center gap-2 text-removed font-medium">
            <Check /> Your sign-up code is ready
          </div>
          <p className="text-sm text-muted">Send this code to {who}. It holds the details you typed and your consent. It is not stored anywhere else, and this website never received it.</p>
          <textarea readOnly value={code} className={cx(inputClass, 'h-28 py-2 font-mono text-xs break-all resize-none')} onFocus={(e) => e.target.select()} />
          <div className="flex flex-wrap gap-2">
            {mailto && (
              <a href={mailto}>
                <Button variant="primary">
                  <Mail /> Email it to {helper || helperEmail}
                </Button>
              </a>
            )}
            <CopyButton text={code} label="Copy code" variant={mailto ? 'quiet' : 'primary'} />
            <Button variant="ghost" onClick={() => setCode(null)}>
              Edit details
            </Button>
          </div>
          <p className="text-xs text-faint">Send it the way you would send your address to a friend you trust. Anyone holding the code can read what you typed.</p>
        </Card>
      ) : (
        <Card className="p-6 grid gap-5 rise">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full legal name">
              <input className={inputClass} value={form.name} onChange={set('name')} autoComplete="name" />
            </Field>
            <Field label="Where you live" hint="This picks the privacy law your letters use.">
              <select className={inputClass} value={form.place} onChange={set('place')}>
                <option value="">Choose…</option>
                <optgroup label="United States">
                  {US.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Elsewhere">
                  {WORLD.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </Field>
          </div>
          <Field label="Email for these requests" hint="Brokers reply here and letters are sent from it. A separate address just for this keeps your inbox clean.">
            <input className={inputClass} type="email" value={form.email} onChange={set('email')} autoComplete="email" />
          </Field>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={form.reply_only} onChange={set('reply_only')} />
            <span>
              That is a brand-new address made only for this.
              <span className="block text-muted text-xs mt-0.5">Then add the emails brokers actually know you by below, so they can find your records.</span>
            </span>
          </label>
          <Field label={form.reply_only ? 'Emails brokers know you by' : 'Other emails brokers may know (optional)'} hint="Separate with commas.">
            <input className={inputClass} value={form.email2} onChange={set('email2')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="City (optional)">
              <input className={inputClass} value={form.city} onChange={set('city')} autoComplete="address-level2" />
            </Field>
            <Field label="State or region (optional)">
              <input className={inputClass} value={form.region} onChange={set('region')} autoComplete="address-level1" />
            </Field>
            <Field label="Country (optional)">
              <input className={inputClass} value={form.country} onChange={set('country')} autoComplete="country-name" />
            </Field>
          </div>
          <p className="text-xs text-muted flex gap-2">
            <Shield className="size-3.5 mt-0.5 text-accent" /> No street address, phone number, birthday or ID. Ever. Letters ask brokers to find you from what they already hold.
          </p>
          <label className="flex items-start gap-3 rounded-xl bg-sunken p-4 text-sm">
            <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>{consentText}</span>
          </label>
          <Button
            variant="primary"
            disabled={!valid}
            className="h-11 justify-self-start px-5"
            onClick={() => {
              const clean = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== '' && v !== false)) as typeof form
              setCode(encodeInvite({ ...clean, consent: { text: consentText, at: Math.floor(Date.now() / 1000) } }))
            }}
          >
            Create my sign-up code <Arrow />
          </Button>
        </Card>
      )}
    </div>
  )
}

function SelfHost() {
  const steps = [
    { t: 'Install it', c: 'pipx install "git+https://github.com/YOUR-ORG/broker-hub"', n: 'Needs Python 3.10+. Free and open source; runs only on your computer.' },
    { t: 'Connect it to Claude', c: 'claude mcp add brokerhub -- brokerhub mcp', n: 'Or add it to any MCP-capable AI app.' },
    { t: 'Turn on this dashboard', c: 'brokerhub serve --install', n: 'A private, read-only connection between this page and your computer.' },
    { t: 'Ask Claude', c: 'Add me to brokerhub, set me up, and put me on a weekly schedule.', n: 'It asks for your details, writes the letters and asks before sending anything.' },
  ]
  return (
    <Card className="p-6 grid gap-5 rise">
      <p className="text-sm text-muted">Everything stays on your computer. Your letters go from your own mailbox. This dashboard reads your progress locally.</p>
      <ol className="grid gap-4">
        {steps.map((s, i) => (
          <li key={i} className="grid grid-cols-[28px_1fr] gap-3">
            <span className="grid size-7 place-items-center rounded-full bg-sunken text-xs font-semibold">{i + 1}</span>
            <div className="grid gap-2 min-w-0">
              <div className="font-medium">{s.t}</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 truncate rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs">{s.c}</code>
                <CopyButton text={s.c} label="" done="" className="w-9 px-0" />
              </div>
              <div className="text-xs text-muted">{s.n}</div>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  )
}
