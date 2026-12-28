// A real model as the lead, the checker and the writer of replies: `pnpm trial --modes real:<OpenRouter model id>`.
//
// The agent package runs as it does in the service: its own harness, its own OpenRouter code, its own provider rules. Its
// requests go through a gate on this computer, which holds the key (nothing else in the trial sees it), refuses a request
// that does not carry the zero-retention rules, adds up what OpenRouter says each answer cost, and stops for good at the
// limit (--usd). The people and sites stay invented, so no request holds anything about anybody.
//
// `recorded` also keeps what a lead was shown, did and said, for real and scripted ones alike.

import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createPiHarness, openrouterModel, type AgentHarness } from '@sepia/agent'
import type { TrialCase } from './cases.ts'
import { readCase, secretsOf, type TrialModel } from './model.ts'

// ───────────── the gate ─────────────

export interface Bill {
  model: string
  usd: number
  /** No cost came with the answer: a figure on the safe side was put down instead. */
  guessed?: boolean
  provider?: string
  tokensIn: number
  tokensOut: number
  cached: number
  ms: number
  status: number
}

export interface Gate {
  url: string
  bills: Bill[]
  /** Requests turned down because the money was used up. A case with one of these says nothing about the model. */
  broke: number
  stop(): void
}

const OPENROUTER = 'https://openrouter.ai'
const PATHS = ['/api/v1/chat/completions', '/api/v1/messages']
/** Put down for an answer that names no cost, and kept free below the limit for answers that are on their way. */
const UNKNOWN_USD = 0.02
const RESERVE_USD = 0.1

/** What every run so far cost, in the file all of them write to. */
export const spentIn = (ledger: string): number => (existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).reduce((n, l) => n + (JSON.parse(l) as Bill).usd, 0) : 0)

/** Usage from a whole answer, streamed or not, in either of OpenRouter's two formats. The last figure of each kind counts. */
export function usageOf(text: string): { usd: number | null; provider?: string; tokensIn: number; tokensOut: number; cached: number } {
  const out = { usd: null as number | null, tokensIn: 0, tokensOut: 0, cached: 0 } as ReturnType<typeof usageOf>
  const parts = text.trimStart().startsWith('{') ? [text] : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
  for (const p of parts) {
    let d: any
    try {
      d = JSON.parse(p)
    } catch {
      continue
    }
    const provider = d.provider ?? d.message?.provider
    if (typeof provider === 'string') out.provider = provider
    for (const u of [d.message?.usage, d.usage]) {
      if (!u) continue
      // With a provider key of our own, OpenRouter's fee and the provider's bill are two figures.
      if (typeof u.cost === 'number') out.usd = u.cost + (u.is_byok === true ? (u.cost_details?.upstream_inference_cost ?? 0) : 0)
      out.tokensIn = Math.max(out.tokensIn, u.prompt_tokens ?? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))
      out.tokensOut = Math.max(out.tokensOut, u.completion_tokens ?? u.output_tokens ?? 0)
      out.cached = Math.max(out.cached, u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? 0)
    }
  }
  return out
}

export async function startGate(o: { key: string; models: readonly string[]; ledger: string; limitUsd: number }): Promise<Gate> {
  const gate: Gate = { url: '', bills: [], broke: 0, stop: () => void server.close() }
  const read = async (req: IncomingMessage) => {
    const parts: Buffer[] = []
    for await (const p of req) parts.push(p as Buffer)
    return Buffer.concat(parts).toString()
  }
  const server = createServer((req, res) => {
    const say = (status: number, message: string) => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: { message, code: status } }))
    }
    void (async () => {
      const raw = await read(req)
      if (!PATHS.includes((req.url ?? '').split('?')[0]!)) return say(404, 'The trial does not go there')
      const body = JSON.parse(raw) as { model: string; provider?: { zdr?: unknown; data_collection?: unknown } }
      if (body.provider?.zdr !== true || body.provider.data_collection !== 'deny') return say(403, 'The request does not ask for zero retention')
      if (!o.models.includes(body.model)) return say(403, `${body.model} is not in this trial`)
      if (spentIn(o.ledger) + RESERVE_USD > o.limitUsd) {
        gate.broke++
        return say(402, 'The money of the trial is used up')
      }
      const started = Date.now()
      const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${o.key}` }
      for (const h of ['accept', 'anthropic-version', 'anthropic-beta']) if (typeof req.headers[h] === 'string') headers[h] = req.headers[h]
      let text = ''
      let status = 0
      try {
        const up = await fetch(`${OPENROUTER}${req.url}`, { method: 'POST', headers, body: raw })
        status = up.status
        res.statusCode = up.status
        res.setHeader('content-type', up.headers.get('content-type') ?? 'application/json')
        const decode = new TextDecoder()
        for await (const chunk of up.body ?? []) {
          text += decode.decode(chunk as Uint8Array, { stream: true })
          res.write(chunk)
        }
        res.end()
      } finally {
        // Written down whatever happened: an answer that broke off may have been paid for.
        const { usd, ...u } = usageOf(text)
        const refused = status >= 400
        const bill: Bill = { model: body.model, usd: usd ?? (refused ? 0 : UNKNOWN_USD), ...(usd === null && !refused ? { guessed: true } : {}), ...u, ms: Date.now() - started, status }
        gate.bills.push(bill)
        appendFileSync(o.ledger, `${JSON.stringify(bill)}\n`)
      }
    })().catch((err) => (res.headersSent ? res.destroy() : say(502, String(err))))
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  gate.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return gate
}

/** The service's own harness with its OpenRouter code, sent through the gate. */
export function realHarness(gate: Gate): AgentHarness {
  return createPiHarness({
    apiKey: 'held-by-the-gate',
    routing: { data_collection: 'deny', zdr: true },
    resolveModel: (id) => {
      const m = openrouterModel(id)
      return { ...m, baseUrl: m.baseUrl.replace(OPENROUTER, gate.url) }
    },
  })
}

// ───────────── what a model was shown and did ─────────────

export interface Step { tool: string; args: any; ok: boolean; said: string }
export interface Waking {
  part: 'lead' | 'checker' | 'other'
  prompt: string
  steps: Step[]
  /** Of the lead's accepted jobs: those that were not on code's own list, and those that lean on something a page or a closed door brought up. */
  own?: number
  followed?: number
  /** Whether code would have done something else with the same case. */
  differs?: boolean
  text: string
  stop: string
  error?: string
  seconds: number
  usd: number
}

const SIDE = new Set(['look', 'wait', 'drop', 'finish'])

/** Holds the lead's accepted jobs against the list code made from the same case. */
export function compare(prompt: string, steps: readonly Step[]): Pick<Waking, 'own' | 'followed' | 'differs'> {
  let c = readCase(prompt)
  let first = c
  let [own, followed] = [0, 0]
  const chose: string[] = []
  for (const s of steps) {
    if (s.tool === 'look' && s.ok) c = readCase(`\n${s.said}`)
    if (!s.ok || SIDE.has(s.tool)) continue
    const a = s.args ?? {}
    const kind = s.tool === 'challenge' ? 'open_listing' : s.tool
    const line = c.open.find((d) => d.kind === kind && (kind === 'web_search' ? false : a.listing ? d.listing === a.listing : d.site === a.site && (kind !== 'search_site' || (d.name === a.name && d.city === (a.city ?? null)))))
    if (!line) own++
    chose.push(line?.id ?? 'own')
    const facts = [a.name, a.city, ...(a.all ?? []), ...(a.any ?? [])].filter(Boolean)
    const found = facts.some((f: string) => c.facts.find((x) => x.id === f && x.standing !== 'given'))
    const around = s.tool === 'web_search' && (a.sites ?? []).some((x: string) => c.sites.get(x)?.state === 'turned away')
    if (found || around || s.tool === 'challenge' || s.tool.startsWith('hand_over')) followed++
  }
  // What code takes from the same list: from the top, one job per site.
  const sites = new Set<string>()
  const codes = first.open.filter((d) => !sites.has(d.site) && sites.add(d.site)).slice(0, chose.length).map((d) => d.id)
  return { own, followed, differs: chose.some((x) => !codes.includes(x)) || steps.some((s) => s.ok && (s.tool === 'drop' || s.tool === 'wait')) }
}

/** A harness that keeps a record of every run. `stats`: the counts a scripted model keeps by itself (score.ts reads them). */
export function recorded(inner: AgentHarness, c: TrialCase, to: Waking[], stats?: TrialModel['stats']): AgentHarness {
  const secrets = secretsOf(c)
  return {
    name: inner.name,
    async run(run) {
      const names = run.tools.map((t) => t.name)
      const part = names.includes('search_site') ? 'lead' : names.includes('report') ? 'checker' : 'other'
      const steps: Step[] = []
      const started = Date.now()
      const r = await inner.run({
        ...run,
        tools: run.tools.map((t) => ({
          ...t,
          async execute(args) {
            const out = await t.execute(args)
            steps.push({ tool: t.name, args, ok: out.ok, said: out.result })
            return out
          },
        })),
        onRejected: async (tool, args, reason) => {
          steps.push({ tool, args, ok: false, said: `not run: ${reason}` })
          await run.onRejected?.(tool, args, reason)
        },
      })
      to.push({ part, prompt: run.prompt, steps, ...(part === 'lead' ? compare(run.prompt, steps) : {}), text: r.finalText, stop: r.stop, ...(r.error ? { error: r.error } : {}), seconds: Math.round((Date.now() - started) / 100) / 10, usd: r.costUsd })
      if (stats) {
        stats[part] += r.steps
        if (part === 'lead') {
          for (const t of [run.prompt, ...steps.map((s) => s.said)]) for (const s of secrets) if (new RegExp(`\\b${s}\\b`, 'i').test(t) && !stats.leaks.includes(s)) stats.leaks.push(s)
          for (const s of steps) if (!s.ok) stats.refusals[s.said.slice(0, 60)] = (stats.refusals[s.said.slice(0, 60)] ?? 0) + 1
          stats.lines.push(`woken -> ${steps.map((s) => `${s.ok ? '' : 'REFUSED '}${s.tool} ${s.args?.listing ?? s.args?.site ?? s.args?.direction ?? (s.args?.sites ?? []).join('+')}`).join(', ') || 'nothing'}`)
        }
      }
      return r
    },
  }
}
