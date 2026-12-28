// AUDIT_ONLY=1 (self mode): "just show me where I am listed". One setting, read in env.ts. While it is on:
//
//   - nothing can be sent or submitted. The two ways out of this program are replaced here, where wiring.ts builds
//     them: the mail driver refuses every message and the browser client refuses every form. Whatever else asks, now
//     or in code written later, meets the same wall;
//   - no model is called: no agent turn runs (runtime.ts), scans read what plain code can (people-search.ts);
//   - no mailbox is needed or read, so setup ends at the audit (onboarding.ts `advance`);
//   - no profile has removal (billing.ts `removalAccess`), as on the free audit. "Yes, that's me" is kept.
//
// Started by scripts/dev.sh --audit. scripts/dev.sh --self turns the setting off again on the same data.

import type { BrowserClient, MailDriver, PageRequest, SearchRequest, VisitOptions, WebSearchRequest } from '@sepia/contracts'

/** What a route answers when it is asked to start something this mode does not do. */
export const AUDIT_ONLY_REFUSAL = {
  error: 'audit_only',
  message: 'Sepia is running as an audit only: it sends and submits nothing. To turn on removal, add a mailbox and a model to .env and start it with scripts/dev.sh --self --own-browser (or --self for the browser inside Docker). Your data stays.',
} as const

/** How a sentence about removal ends in this mode: "Sepia asks them to remove it once you ...". */
export const TURN_ON_REMOVAL = 'once you turn on removal (scripts/dev.sh --self)'

export class AuditOnlyError extends Error {
  constructor() {
    super('Audit only (AUDIT_ONLY): nothing is sent or submitted.')
    this.name = 'AuditOnlyError'
  }
}

/** The mail driver of an audit-only install: it has no mailbox, sends nothing and reads nothing. */
export function noMail(): MailDriver {
  return {
    kind: 'smtp',
    async send() {
      throw new AuditOnlyError()
    },
    async provisionMailbox() {
      throw new AuditOnlyError()
    },
    async poll() {
      return []
    },
  }
}

/** What a browser client can do without sending anything: for a wrapper that only changes how forms go out. */
export const looks = (browser: BrowserClient): Omit<BrowserClient, 'fill'> => ({
  ...(browser.search ? { search: (req: SearchRequest, o?: VisitOptions) => browser.search!(req, o) } : {}),
  ...(browser.page ? { page: (req: PageRequest, o?: VisitOptions) => browser.page!(req, o) } : {}),
  ...(browser.webSearch ? { webSearch: (req: WebSearchRequest, o?: VisitOptions) => browser.webSearch!(req, o) } : {}),
})

/** The browser client of an audit-only install: it searches, with plain code only, and never fills in a form. */
export function searchOnly(browser: BrowserClient): BrowserClient {
  return {
    async fill() {
      throw new AuditOnlyError()
    },
    ...looks(browser),
    ...(browser.search ? { search: (req: SearchRequest, o?: VisitOptions) => browser.search!({ ...req, useAi: false }, o) } : {}),
  }
}
