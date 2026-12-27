// Operator commands for the update emails (docs/customer-updates.md). Nothing here sends to a customer or marks
// anything as told: `preview` and `render` are dry runs on the real database, `samples` uses made-up numbers.
//
//   pnpm --filter @sepia/api updates preview <email | user id> [--at 2027-02-09T16:10:00Z]    what would go out now, and why not
//   pnpm --filter @sepia/api updates render  <email | user id> <folder> [--at …]              every message this account's numbers can fill, as files
//   pnpm --filter @sepia/api updates samples <folder>                                         every message, from made-up numbers
//   pnpm --filter @sepia/api updates samples --mailpit                                        the same into Mailpit (MODE=dev only)
//   pnpm --filter @sepia/api updates status                                                   what went out this week, and how much of the mail plan is left

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { UpdateMessage } from '@sepia/contracts'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { MAIL_SHARE } from './mail-watch.ts'
import { emailOf, explain, preview } from './notices.ts'
import { samples } from './notice-samples.ts'
import { createDeps, type Deps } from './wiring.ts'

function usage(): never {
  console.error('usage: updates preview <email|user id> [--at TIME] | render <email|user id> <folder> [--at TIME] | samples <folder>|--mailpit | status')
  process.exit(2)
}

const inlined = (html: string, inline: { contentId: string; content: string }[]) => inline.reduce((h, i) => h.replaceAll(`cid:${i.contentId}`, `data:image/png;base64,${i.content}`), html)

/** One file of each part, and an index to look through them. The pictures are inside, as they are in the email. */
async function write(deps: Pick<Deps, 'env'>, folder: string, all: { name: string; message: UpdateMessage }[]): Promise<void> {
  await mkdir(folder, { recursive: true })
  for (const { name, message } of all) {
    const mail = emailOf(deps, { loginId: 'preview', state: {} }, message)
    await writeFile(join(folder, `${name}.txt`), `Subject: ${mail.subject}\n\n${mail.text}`)
    if ('html' in mail && mail.html) await writeFile(join(folder, `${name}.html`), inlined(mail.html, mail.inline))
  }
  await writeFile(join(folder, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Updates</title><body style="margin:0;background:#D9D4C9;font:13px monospace">${all.map((a) => `<p style="margin:24px auto 8px;max-width:600px">${a.name}: ${a.message.subject}</p><iframe src="${a.name}.html" style="display:block;margin:0 auto;border:0;width:640px;height:1100px"></iframe>`).join('')}`)
  console.log(`${all.length} messages in ${folder} (open index.html)`)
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
    if (who !== '--mailpit') await write(deps, who, samples())
    else {
      if (deps.env.mode !== 'dev' || deps.mail.kind !== 'mailpit') throw new Error('Samples are mailed to Mailpit only: MODE=dev and MAIL_DRIVER=mailpit')
      for (const { message } of samples()) await deps.mail.send({ to: 'sample@example.com', ...emailOf(deps, { loginId: 'preview', state: {} }, message) })
      console.log(`${samples().length} messages are in Mailpit`)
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
      await write(deps, folder, found.possible)
    } else {
      for (const line of explain(found)) console.log(line)
      if (found.due) {
        const mail = emailOf(deps, found.situation, found.due.message)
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
