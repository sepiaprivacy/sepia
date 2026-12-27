// A managed adult's own window on what is done in their name.
//
// An adult added to a household as "managed" has no login. The person who manages them can send them a private link
// (POST /api/household/members/:profileId/share). Whoever holds the link sees, without signing in: who manages the
// profile, the authorization that was signed for them, and every request made in their name with its status. They
// can also stop it all with one button. That withdraws the authorization signed for them, deletes queued work, and
// tells the people who manage them. The stop is kept on the profile (not on the link, which a new link replaces),
// and while it stands nobody can sign for them or resume the agent. Only they can allow it again, from this page.
//
// The link shows no letters, replies, addresses or listings: it answers "what is being done for me", and a link can
// be forwarded. Only a hash of the token is stored, and the address it was mailed to is not kept.

import { createHash, randomBytes } from 'node:crypto'
import { ShareTokenInput, VIEW_LINK_DAYS, type SharedView } from '@sepia/contracts'
import type { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { allowAgainByPerson, stopByPerson } from './authorization.ts'
import { accountMail } from './notice-email.ts'
import { noticeAccountChange } from './notices.ts'
import type { Vars } from './tenancy.ts'
import { toRow, totalsFor } from './views.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
export const VIEW_LINKS_PER_DAY = 3
const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

/** Create the link for a managed adult and mail it to them. The caller has already checked who may do this. */
export async function sendViewLink(deps: Deps, p: { profileId: string; createdBy: string; email: string }): Promise<void> {
  const { store, env } = deps
  const token = randomBytes(32).toString('base64url')
  await store.createViewLink({ tokenHash: hashToken(token), profileId: p.profileId, createdBy: p.createdBy, expiresAt: Date.now() + VIEW_LINK_DAYS * DAY })
  const manager = await store.getCustomer(p.createdBy)
  await deps.mail.send({
    to: p.email,
    ...accountMail(deps, {
      subject: 'What is done in your name',
      headline: ['What is done in your name.', 'You can stop it.'],
      intro: 'Sepia Privacy asks data brokers to delete your personal data. This private link shows what has been done.',
      paragraphs: [
        `${manager?.legalName ?? 'Someone who looks after your affairs'} set this up and says you agreed to it.`,
        `The link works for ${VIEW_LINK_DAYS} days and needs no account. Anyone who has it can see the same page, so keep it to yourself.`,
        'If you did not agree to this, open the link and choose "Stop everything", or write to us.',
      ],
      button: { label: 'See what was done', url: `${env.appUrl}/shared?token=${encodeURIComponent(token)}` },
      why: 'You get this because somebody who looks after your affairs gave us this address.',
    }),
  })
  await store.addEvent(p.profileId, { actor: 'user', kind: 'view_link_sent', ref: null, summary: 'A private link to this page of requests was sent to the person it is about.', data: { sentBy: p.createdBy } })
}

async function view(deps: Deps, token: string): Promise<{ view: SharedView; profileId: string; tokenHash: string }> {
  const tokenHash = hashToken(token)
  const link = await deps.store.getViewLink(tokenHash)
  const customer = link ? await deps.store.getCustomer(link.profileId) : null
  // The same answer for a wrong, expired or revoked link, and for a profile that was deleted since.
  if (!link || !customer) throw new HTTPException(404, { res: Response.json({ error: 'invalid_link', message: 'This link is not valid any more. Ask for a new one.' }, { status: 404 }) })
  const now = Date.now()
  const [requests, manager] = await Promise.all([deps.store.listRequests(link.profileId), deps.store.getCustomer(link.createdBy)])
  const rows = requests.map((r) => toRow(r, now))
  const t = totalsFor(rows)
  const a = customer.authorization
  return {
    profileId: link.profileId,
    tokenHash,
    view: {
      name: customer.legalName,
      managedBy: manager?.legalName ?? null,
      // A profile being deleted reads as stopped for the seconds it still exists.
      status: customer.status === 'deleting' ? 'paused' : customer.status,
      authorization: a ? { signedAt: a.signedAt, signedBy: a.signedName, text: a.text ?? null } : null,
      totals: { contacted: t.contacted, confirmedDeleted: t.confirmedDeleted, noRecord: t.noRecord, optedOut: t.optedOut, waiting: t.waiting },
      requests: rows.filter((r) => r.sentAt != null || r.group === 'removed').map((r) => ({ broker: r.broker, label: r.label, sentAt: r.sentAt })),
      stoppedAt: customer.stoppedByPersonAt,
      expiresAt: link.expiresAt,
    },
  }
}

/** Public: no session. The token is the only key, so nothing here takes a profile id from the caller. */
export function sharedViewRoutes(app: Hono<Vars>, deps: Deps) {
  const token = async (req: Request): Promise<string> => {
    const parsed = ShareTokenInput.safeParse(await req.json().catch(() => null))
    if (!parsed.success) throw new HTTPException(400, { res: Response.json({ error: 'invalid_input' }, { status: 400 }) })
    return parsed.data.token
  }

  app.post('/api/shared', async (c) => {
    const v = await view(deps, await token(c.req.raw))
    await deps.store.touchViewLink(v.tokenHash, { viewed: true })
    return c.json(v.view)
  })

  app.post('/api/shared/stop', async (c) => {
    const key = await token(c.req.raw)
    const v = await view(deps, key)
    if (await stopByPerson(deps, v.profileId)) {
      await deps.store.touchViewLink(v.tokenHash, { stopped: true })
      await noticeAccountChange(deps, v.profileId, 'stopped_by_person')
    }
    return c.json((await view(deps, key)).view)
  })

  // The person takes their stop back. Nothing starts by it: someone has to sign for them again first.
  app.post('/api/shared/start', async (c) => {
    const key = await token(c.req.raw)
    const v = await view(deps, key)
    if (await allowAgainByPerson(deps, v.profileId, 'person')) await noticeAccountChange(deps, v.profileId, 'allowed_by_person')
    return c.json((await view(deps, key)).view)
  })
}
