import { useState } from 'react'
import { bridgeUrl, DEFAULT_BRIDGE, setBridgeUrl, useBridge } from '../lib/data'
import { Button, Card, Chip, CopyButton, Field, inputClass } from '../components/ui'

export function Connect() {
  const [url, setUrl] = useState(bridgeUrl())
  const health = useBridge<{ ok: boolean; people: number }>('/api/health', 5000)
  const origin = location.origin
  const commands = [
    { t: 'Keep the hub bridge running in the background', c: 'brokerhub serve --install' },
    { t: 'Allow this dashboard to read it', c: `brokerhub origins add ${origin}` },
    { t: 'Connect Claude Code to the hub', c: 'claude mcp add brokerhub -- brokerhub mcp' },
  ]
  return (
    <div className="mx-auto max-w-2xl grid gap-6">
      <div className="rise">
        <h1 className="text-3xl font-semibold tracking-tight">Connect your hub</h1>
        <p className="text-muted mt-2 leading-relaxed">
          This page is just a viewer. It reads progress from Broker Hub on this computer through a read-only connection to <code className="font-mono text-sm">127.0.0.1</code>. Your data never travels to the site that
          serves this page.
        </p>
      </div>
      <Card className="p-5 flex items-center gap-3 rise">
        <Chip tone={health.status === 'online' ? 'good' : health.status === 'checking' ? 'neutral' : 'bad'}>
          {health.status === 'online' ? `Connected · ${health.data?.people ?? 0} people` : health.status === 'checking' ? 'Checking…' : 'Not connected'}
        </Chip>
        {health.status === 'offline' && <span className="text-xs text-muted truncate">{health.error}</span>}
      </Card>
      <Card className="p-6 grid gap-5 rise">
        {commands.map((s, i) => (
          <div key={i} className="grid gap-2">
            <div className="text-sm font-medium">
              {i + 1}. {s.t}
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs">{s.c}</code>
              <CopyButton text={s.c} label="" done="" className="w-9 px-0" />
            </div>
          </div>
        ))}
        <p className="text-xs text-muted">Safari blocks secure pages from reading local servers. Use Chrome, Edge, Arc or Firefox, or run the dashboard locally.</p>
      </Card>
      <Card className="p-6 grid gap-4 rise">
        <Field label="Bridge address" hint="Change it only if you started the bridge on a different port.">
          <input className={inputClass} value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button
            variant="primary"
            onClick={() => {
              setBridgeUrl(url)
              health.reload()
            }}
          >
            Save and test
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setUrl(DEFAULT_BRIDGE)
              setBridgeUrl(DEFAULT_BRIDGE)
              health.reload()
            }}
          >
            Reset
          </Button>
        </div>
      </Card>
    </div>
  )
}
