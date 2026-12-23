import type { BrowserClient, FillRequest, FillResult, InboundMail, MailDriver, OutboundMail, SearchRequest, SearchResult } from '@sepia/contracts'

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

export type FillScript = (req: FillRequest, call: number) => Partial<FillResult> & { outcome: FillResult['outcome'] }

export type SearchScript = (req: SearchRequest, call: number) => Partial<SearchResult> & { outcome: SearchResult['outcome'] }

export interface FakeBrowser extends BrowserClient {
  calls: FillRequest[]
  script: FillScript
  searches: SearchRequest[]
  searchScript: SearchScript
  search(req: SearchRequest): Promise<SearchResult>
}

export function createFakeBrowser(script: FillScript = () => ({ outcome: 'submitted' }), searchScript: SearchScript = () => ({ outcome: 'none' })): FakeBrowser {
  const browser: FakeBrowser = {
    calls: [],
    script,
    searches: [],
    searchScript,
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
