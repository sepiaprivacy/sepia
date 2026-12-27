// Operator commands for the update emails (docs/customer-updates.md). Nothing here sends to a customer or marks
// anything as told: `preview` and `render` are dry runs on the real database, `samples` uses made-up numbers.
//
//   pnpm --filter @sepia/api updates preview <email | user id> [--at 2027-02-09T16:10:00Z]    what would go out now, and why not
//   pnpm --filter @sepia/api updates render  <email | user id> <folder> [--at …]              every message this account's numbers can fill, as files
//   pnpm --filter @sepia/api updates samples <folder>                                         every email there is, from made-up numbers
//   pnpm --filter @sepia/api updates samples --mailpit                                        the same into Mailpit (MODE=dev only)
//   pnpm --filter @sepia/api updates status                                                   what went out this week, and how much of the mail plan is left

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OutboundMail, UpdateMessage } from '@sepia/contracts'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { MAIL_SHARE } from './mail-watch.ts'
import { emailOf, explain, preview } from './notices.ts'
import { accountMail } from './notice-email.ts'
import { accountSamples, samples } from './notice-samples.ts'
import { createDeps, type Deps } from './wiring.ts'

function usage(): never {
  console.error('usage: updates preview <email|user id> [--at TIME] | render <email|user id> <folder> [--at TIME] | samples <folder>|--mailpit | status')
  process.exit(2)
}

const inlined = (html: string, inline: { contentId: string; content: string }[]) => inline.reduce((h, i) => h.replaceAll(`"cid:${i.contentId}"`, `"data:image/png;base64,${i.content}"`), html)

interface Page {
  name: string
  mail: { from: string; subject: string; text: string; html?: string; inline?: { contentId: string; content: string }[] }
}
const pagesOf = async (deps: Pick<Deps, 'env' | 'log'>, all: { name: string; message: UpdateMessage }[], state: { discreet?: boolean } = {}): Promise<Page[]> => {
  const out: Page[] = []
  for (const { name, message } of all) out.push({ name, mail: await emailOf(deps, { loginId: 'preview', state }, message) })
  return out
}
/** Every email there is: the updates, one of each in discreet mode, and account email. */
async function everyPage(deps: Pick<Deps, 'env' | 'log'>): Promise<Page[]> {
  const updates = samples()
  const discreet = updates.filter((u) => u.name === '13-week' || u.name === '12-needs-you').map((u) => ({ ...u, name: `27-discreet-${u.name.slice(3)}` }))
  return [
    ...(await pagesOf(deps, updates)),
    ...(await pagesOf(deps, discreet, { discreet: true })),
    ...accountSamples(deps.env.appUrl).flatMap((a) => (a.name === '25-new-sign-in' || a.mail.discreet ? [{ name: `27-discreet-${a.name.slice(3)}`, mail: accountMail(deps, a.mail, true) }] : [])),
    ...accountSamples(deps.env.appUrl).map((a) => ({ name: a.name, mail: accountMail(deps, a.mail) })),
  ].sort((a, b) => (a.name < b.name ? -1 : 1))
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
/** One file of each part, and an index to look through them. The pictures are inside, as they are in the email. */
async function write(folder: string, all: Page[]): Promise<void> {
  await mkdir(folder, { recursive: true })
  for (const { name, mail } of all) {
    await writeFile(join(folder, `${name}.txt`), `From: ${mail.from}\nSubject: ${mail.subject}\n\n${mail.text}`)
    await writeFile(join(folder, `${name}.html`), mail.html ? inlined(mail.html, mail.inline ?? []) : `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><pre style="font:15px/1.5 system-ui;white-space:pre-wrap;padding:24px;max-width:600px">${esc(mail.text)}</pre>`)
  }
  const list = all.map((a) => `<li><a href="#${a.name}">${a.name}</a></li>`).join('')
  const frames = all.map((a) => `<section id="${a.name}"><h2>${esc(a.mail.subject)}</h2><p>${esc(a.mail.from)} · <a href="${a.name}.html">alone</a> · <a href="${a.name}.txt">as text</a></p><div><iframe src="${a.name}.html" width="640" loading="lazy"></iframe><iframe src="${a.name}.html" width="375" loading="lazy"></iframe></div></section>`).join('')
  await writeFile(
    join(folder, 'index.html'),
    `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Every email</title><style>body{margin:0;background:light-dark(#D9D4C9,#3A3531);font:14px/1.5 system-ui}nav{position:fixed;inset:0 auto 0 0;width:210px;overflow:auto;padding:16px;font-family:ui-monospace,monospace;font-size:12px}ul{list-style:none;margin:0;padding:0}main{margin-left:240px;padding:8px 24px 80px}h2{font-weight:500;font-size:20px;margin:56px 0 0}p{margin:4px 0 14px}div{display:flex;gap:24px;align-items:flex-start}iframe{border:0;height:1200px;flex:none}a{color:inherit}</style><nav><ul>${list}</ul></nav><main>${frames}</main>`,
  )
  console.log(`${all.length} emails in ${folder} (open index.html)`)
}

loadDotEnv()
const args = process.argv.slice(2)
const flag = args.indexOf('--at')
const time = flag >= 0 ? Date.parse(args.splice(flag, 2)[1] ?? '') : Date.now()
const [command, who, folder] = args
if (!command || Number.isNaN(time)) usage()

const deps = createDeps(process.env, { log: createLogger({ service: 'updates-cli' }, 'warn') })
try {
  if (command === 'samples') {
    if (!who) usage()
    if (who !== '--mailpit') await write(who, await everyPage(deps))
    else {
      if (deps.env.mode !== 'dev' || deps.mail.kind !== 'mailpit') throw new Error('Samples are mailed to Mailpit only: MODE=dev and MAIL_DRIVER=mailpit')
      const all = await everyPage(deps)
      for (const { mail } of all) await deps.mail.send({ to: 'sample@example.com', ...mail } as OutboundMail)
      console.log(`${all.length} emails are in Mailpit`)
    }
  } else if (command === 'status') {
    const rows = await deps.db.$client<{ status: string; kind: string; n: number }[]>`select status, kind, count(*)::int as n from customer_updates where at > ${Date.now() - 7 * 86_400_000} group by 1, 2 order by 1, 2`
    console.log(`Updates are ${deps.env.updates.on ? 'on' : `off${deps.env.updates.allow.length ? `, but for ${deps.env.updates.allow.length} on the list (UPDATES_ALLOW)` : ''}. Only what needs the person is written (CUSTOMER_UPDATES)`}.`)
    console.log(rows.length ? `Last 7 days:\n${rows.map((r) => `  ${r.status.padEnd(8)} ${r.kind.padEnd(16)} ${r.n}`).join('\n')}` : 'Nothing was written in the last 7 days.')
    const { n } = await deps.store.mailSent()
    const plan = deps.env.mailPlanPerMonth
    console.log(plan ? `Mail this month: ${n} of ${plan}. Updates wait from ${Math.floor(plan * MAIL_SHARE.updates)}, letters from ${Math.floor(plan * MAIL_SHARE.letters)}.` : `Mail this month: ${n}. MAIL_PLAN_PER_MONTH is not set, so nothing is held back for sign-in links.`)
  } else if (command === 'preview' || command === 'render') {
    if (!who) usage()
    const userId = who.includes('@') ? await deps.store.loginByEmail(who) : who
    const found = userId ? await preview(deps, userId, time) : null
    if (!found) throw new Error('no account with that address or id')
    if (command === 'render') {
      if (!folder) usage()
      await write(folder, await pagesOf(deps, found.possible, found.situation.state))
    } else {
      for (const line of explain(found)) console.log(line)
      if (found.due) {
        const mail = await emailOf(deps, found.situation, found.due.message)
        console.log(`\nFrom: ${mail.from}\nSubject: ${mail.subject}\n\n${mail.text}`)
      }
      console.log('\nNothing was sent, and nothing was marked as told.')
    }
  } else usage()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await deps.close()
}
