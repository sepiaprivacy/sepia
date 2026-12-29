// The routes of the signed-in app's own places (contracts SIGNED_IN_ROUTES). Each acts on the profile of the request and nothing
// else (tenancy.ts): an id that belongs to somebody else finds nothing, like one that does not exist.

import { AskAnswerInput, AskPutAwayInput, AskRecallInput, InfoItemInput, NewsQuery, NewsSeenInput } from '@sepia/contracts'
import type { Context, Hono } from 'hono'
import { pictureCache } from './app-version.ts'
import { answerAsk, asksView, putAwayAsk } from './asks.ts'
import { informationTrail, informationView, removeInformation } from './information.ts'
import { newsPage } from './news.ts'
import { factsOf } from './notice-facts.ts'
import { reportsOf } from './progress.ts'
import { pageFile, requestFile, searchFile, type FileContext } from './report-file.ts'
import { searchReport } from './searches.ts'
import { pageStory, reportsView, requestReport } from './stories.ts'
import type { Vars } from './tenancy.ts'
import { localTime, zoneOf } from './time-zone.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'report'

export function signedInRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  const { store } = deps
  const missing = (c: Context) => c.json({ error: 'not_found' }, 404)

  // ── What's new ──
  app.get('/api/news', async (c) => {
    const q = NewsQuery.safeParse({ before: c.req.query('before') || undefined, limit: c.req.query('limit') || undefined })
    if (!q.success) return c.json({ error: 'invalid_input', issues: q.error.issues }, 400)
    return c.json(await newsPage(deps, c.get('userId'), c.get('profileId'), q.data))
  })
  // Older apps send nothing with it, not even a body: then everything until now was read.
  app.post('/api/progress/seen', async (c) => {
    const body = NewsSeenInput.safeParse(await c.req.json().catch(() => ({})))
    if (!body.success) return c.json({ error: 'invalid_input', issues: body.error.issues }, 400)
    const now = Date.now()
    await store.readNews(c.get('userId'), c.get('profileId'), Math.min(body.data.upTo ?? now, now))
    return c.json({ ok: true, readTo: await store.newsReadTo(c.get('userId'), c.get('profileId')) })
  })

  // ── What would help ──
  const asks = async (c: Context<Vars>) => c.json(await asksView(deps, c.get('userId'), c.get('profileId')))
  app.get('/api/asks', asks)
  app.post('/api/asks/answer', async (c) => {
    const refused = await answerAsk(deps, c.get('userId'), c.get('profileId'), await input(c, AskAnswerInput))
    return refused ? c.json({ error: refused.error, message: refused.message }, refused.status) : asks(c)
  })
  app.post('/api/asks/dismiss', async (c) => {
    const refused = await putAwayAsk(deps, c.get('userId'), c.get('profileId'), await input(c, AskPutAwayInput))
    return refused ? c.json({ error: refused.error, message: refused.message }, refused.status) : asks(c)
  })
  app.post('/api/asks/recall', async (c) => {
    await store.recallAsk(c.get('profileId'), (await input(c, AskRecallInput)).key)
    return asks(c)
  })

  // ── Reports ──
  app.get('/api/reports', async (c) => {
    const profileId = c.get('profileId')
    const [record, listings] = await Promise.all([store.progressRecord(profileId), store.listListings(profileId)])
    return c.json(await reportsView(deps, profileId, reportsOf(factsOf(record, listings, Date.now()).firstAt, Date.now())))
  })
  app.get('/api/searches/:id', async (c) => {
    const r = await searchReport(deps, c.get('profileId'), c.req.param('id'))
    return r ? c.json(r) : missing(c)
  })
  app.get('/api/requests/:ref/report', async (c) => {
    const r = await requestReport(deps, c.get('profileId'), c.req.param('ref'))
    return r ? c.json(r) : missing(c)
  })
  app.get('/api/people-search/listings/:id/story', async (c) => {
    const r = await pageStory(deps, c.get('profileId'), c.req.param('id'))
    return r ? c.json(r) : missing(c)
  })
  app.get('/api/people-search/opt-outs/:id/screenshot', async (c) => {
    const run = (await store.listOptOutRuns(c.get('profileId'))).find((r) => r.id === c.req.param('id'))
    const png = run?.screenshotKey ? await store.readFile(run.screenshotKey) : null
    return png ? c.body(new Uint8Array(png), 200, { 'content-type': 'image/png', 'cache-control': pictureCache(c) }) : missing(c)
  })

  // ── the same as files ──
  const context = async (c: Context<Vars>): Promise<FileContext> => {
    const [person, reader] = await Promise.all([store.getCustomer(c.get('profileId')), store.getCustomer(c.get('userId'))])
    return { name: person?.legalName ?? 'this profile', tz: zoneOf({ timeZone: reader?.timeZone ?? null, jurisdiction: reader?.jurisdiction ?? null, region: reader?.region ?? null }).name, now: Date.now() }
  }
  const file = (c: Context, html: string, what: string, at: number, tz: string) =>
    c.body(html, 200, {
      'content-type': 'text/html; charset=utf-8',
      // Always saved, never shown on this address: it holds texts of other sites, and this is where the session is good.
      'content-disposition': `attachment; filename="sepia-${what}-${localTime(at, tz).day}.html"`,
      'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
  app.get('/api/searches/:id/file', async (c) => {
    const r = await searchReport(deps, c.get('profileId'), c.req.param('id'))
    if (!r) return missing(c)
    const ctx = await context(c)
    return file(c, await searchFile(deps, c.get('profileId'), r, ctx), 'search', r.startedAt, ctx.tz)
  })
  app.get('/api/requests/:ref/file', async (c) => {
    const r = await requestReport(deps, c.get('profileId'), c.req.param('ref'))
    if (!r) return missing(c)
    const ctx = await context(c)
    return file(c, await requestFile(deps, c.get('profileId'), r, ctx), slug(r.request.broker), ctx.now, ctx.tz)
  })
  app.get('/api/people-search/listings/:id/file', async (c) => {
    const r = await pageStory(deps, c.get('profileId'), c.req.param('id'))
    if (!r) return missing(c)
    const ctx = await context(c)
    return file(c, await pageFile(deps, c.get('profileId'), r, ctx), slug(r.site.name), ctx.now, ctx.tz)
  })

  // ── Your information ──
  app.get('/api/information', async (c) => c.json(await informationView(deps, c.get('userId'), c.get('profileId'))))
  app.post('/api/information/trail', async (c) => {
    const r = await informationTrail(deps, c.get('userId'), c.get('profileId'), (await input(c, InfoItemInput)).id)
    return r ? c.json(r) : missing(c)
  })
  app.post('/api/information/remove', async (c) => {
    const refused = await removeInformation(deps, c.get('userId'), c.get('profileId'), (await input(c, InfoItemInput)).id)
    if (refused) return c.json({ error: refused.error, message: refused.message }, refused.status)
    return c.json(await informationView(deps, c.get('userId'), c.get('profileId')))
  })
}
