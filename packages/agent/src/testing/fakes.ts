import type { BrowserClient, FillRequest, FillResult, InboundMail, MailDriver, OutboundMail, PageRequest, PageResult, SearchRequest, SearchResult, WebSearchRequest, WebSearchResult } from '@sepia/contracts'

export interface FakeMail extends MailDriver {
  sent: (OutboundMail & { messageId: string })[]
}

export function createFakeMail(domain = 'mail.test'): FakeMail {
  let n = 0
  const mail: FakeMail = {
    kind: 'mailpit',
    sent: [],
    async send(m) {
      const messageId = `<out-${++n}@${domain}>`
      mail.sent.push({ ...m, messageId })
      return { messageId }
    },
    async provisionMailbox(hint) {
      return `${hint}@${domain}`
    },
    async poll() {
      return []
    },
  }
  return mail
}

/** One white pixel. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

export type FillScript = (req: FillRequest, call: number) => Partial<FillResult> & { outcome: FillResult['outcome'] }

export type SearchScript = (req: SearchRequest, call: number) => Partial<SearchResult> & { outcome: SearchResult['outcome'] }

/** What a listing's own page shows, as lines of its main text, or how else opening it ended. */
export type PageScript = (req: PageRequest) => string[] | (Partial<PageResult> & { outcome: PageResult['outcome'] })
/** What a search engine shows. Results that name one of the names are pictured, as the real service does. */
export type WebScript = (req: WebSearchRequest, call: number) => { title: string; url: string; snippet: string }[] | (Partial<WebSearchResult> & { outcome: WebSearchResult['outcome'] })

export interface FakeBrowser extends BrowserClient {
  calls: FillRequest[]
  script: FillScript
  searches: SearchRequest[]
  searchScript: SearchScript
  search(req: SearchRequest): Promise<SearchResult>
  pages: PageRequest[]
  pageScript: PageScript
  page(req: PageRequest): Promise<PageResult>
  webSearches: WebSearchRequest[]
  webScript: WebScript
  webSearch(req: WebSearchRequest): Promise<WebSearchResult>
}

export function createFakeBrowser(script: FillScript = () => ({ outcome: 'submitted' }), searchScript: SearchScript = () => ({ outcome: 'none' })): FakeBrowser {
  const browser: FakeBrowser = {
    calls: [],
    script,
    searches: [],
    searchScript,
    pages: [],
    pageScript: () => ({ outcome: 'failed', why: 'empty' }),
    webSearches: [],
    webScript: () => [],
    async fill(req) {
      browser.calls.push(structuredClone(req))
      const r = browser.script(req, browser.calls.length)
      // What the real service's own code reports. By default the fake is an honest run on a form that takes every
      // value (the listing's link too), and a record it says it chose was on the page. A script overrides any of it.
      const seen = { typedKeys: Object.keys(req.values), pickedOnPage: !!r.picked, sameNameShown: 1, otherRecordClicks: 0 }
      return { finalUrl: req.url, screenshot: null, notes: '', steps: 3, model: 'fake-browser', seconds: 1, ...seen, ...r }
    },
    async search(req) {
      browser.searches.push(structuredClone(req))
      const r = browser.searchScript(req, browser.searches.length)
      return { candidates: [], finalUrl: req.url, screenshot: null, notes: '', steps: 3, model: 'fake-browser', seconds: 1, ...r }
    },
    async page(req) {
      browser.pages.push(structuredClone(req))
      const r = browser.pageScript(req)
      const over = Array.isArray(r) ? { outcome: 'read' as const, lines: r.map((text) => ({ text, kind: 'main' as const })) } : r
      const proof = { startUrl: req.url, finalUrl: req.url, pageTitle: null, startedAt: Date.now(), finishedAt: Date.now(), answer: null, httpStatus: 200, browser: 'local' }
      return { lines: [], textHash: 'hash', truncated: false, screenshot: PNG, seconds: 1, proof, ...over }
    },
    async webSearch(req) {
      browser.webSearches.push(structuredClone(req))
      const r = browser.webScript(req, browser.webSearches.length)
      const base = { engine: req.engine, results: [], textHash: null, screenshot: PNG, seconds: 1, proof: { startUrl: `https://${req.engine}.example/?q=${encodeURIComponent(req.query)}`, finalUrl: null, pageTitle: null, startedAt: Date.now(), finishedAt: Date.now(), answer: null, httpStatus: 200, browser: 'local' } }
      if (!Array.isArray(r)) return { ...base, ...r }
      return { ...base, outcome: 'read', textHash: 'hash', results: r.map((x, i) => ({ ...x, rank: i + 1, host: new URL(x.url).hostname, quality: 'exact' as const, fits: true, screenshot: PNG })) }
    },
  }
  return browser
}

/** A broker reply as the mail pipeline would hand it over. */
export function inbound(p: { from: string; to: string; subject: string; text: string; inReplyTo?: string; spf?: InboundMail['spf']; dkim?: InboundMail['dkim']; at?: number; replyTo?: string; attachments?: string[] }): InboundMail {
  return {
    to: p.to,
    from: p.from,
    subject: p.subject,
    text: p.text,
    messageId: `<in-${Math.random().toString(36).slice(2)}@${p.from.split('@')[1] ?? 'x'}>`,
    ...(p.inReplyTo ? { inReplyTo: p.inReplyTo } : {}),
    references: p.inReplyTo ? [p.inReplyTo] : [],
    spf: p.spf ?? 'pass',
    dkim: p.dkim ?? 'pass',
    receivedAt: p.at ?? Date.now(),
    raw: '',
    ...(p.replyTo ? { replyTo: p.replyTo } : {}),
    ...(p.attachments ? { attachments: p.attachments } : {}),
  }
}
