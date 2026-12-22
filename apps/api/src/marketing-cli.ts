// Operator commands for marketing email (docs/marketing.md). Customers never reach any of this.
//
//   pnpm --filter @sepia/api marketing preview <file.md> [--out <file.html>]       render to a local file (+ .txt;
//                                                                                  default: <tmp>/sepia-marketing/)
//   pnpm --filter @sepia/api marketing test <file.md> --to <address>               one copy to a confirmed address
//   pnpm --filter @sepia/api marketing send <file.md> --segment <segment>          dry run: who would get it
//   pnpm --filter @sepia/api marketing send <file.md> --segment <segment> --confirm   send it
//   pnpm --filter @sepia/api marketing segments                                    how many accounts each segment holds
//   pnpm --filter @sepia/api marketing status <campaign id>                        what was sent
//
// Paths are relative to where you run it; pnpm --filter runs in apps/api, so `marketing/2026-12-….md` works.
// Segments: free_not_upgraded | all_opted_in.

import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { MarketingConfigError } from '@sepia/mail'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { isSegment, loadCampaign, renderFor, SEGMENTS, selectSegment, sendCampaign, sendTest } from './marketing-campaigns.ts'
import { CampaignError } from './marketing-email.ts'
import { createDeps } from './wiring.ts'

loadDotEnv()
const [command, file, ...rest] = process.argv.slice(2)
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`)
  return i >= 0 ? (rest[i + 1] ?? '') : null
}
const has = (name: string) => rest.includes(`--${name}`)

function usage(): never {
  console.error(`usage:
  marketing preview <file.md> [--out <file.html>]
  marketing test <file.md> --to <confirmed address>
  marketing send <file.md> --segment ${SEGMENTS.join('|')} [--confirm]
  marketing segments
  marketing status <campaign id>`)
  process.exit(2)
}
if (!command) usage()

// The CLI never runs jobs: it builds the same dependencies as the API, without starting workers.
const deps = createDeps(process.env, { log: createLogger({ service: 'marketing-cli' }, 'warn') })
const at = (base: string) => resolve(process.env.INIT_CWD ?? process.cwd(), base)

try {
  if (deps.env.mode === 'self') throw new CampaignError('there is no marketing email in self mode')
  switch (command) {
    case 'preview': {
      if (!file) usage()
      const campaign = loadCampaign(at(file))
      // Default: the system temp folder, so previews never end up in the repository.
      const outFlag = flag('out')
      const dir = join(tmpdir(), 'sepia-marketing')
      if (!outFlag) mkdirSync(dir, { recursive: true })
      const out = outFlag ? at(outFlag) : join(dir, `${campaign.id}.html`)
      mkdirSync(dirname(out), { recursive: true })
      const mail = renderFor(deps, campaign, { userId: 'preview', provider: 'preview', vars: { listings: 3, listings_word: 'listings', them: 'them' } })
      // The preview shows the logo from disk instead of the inline attachment.
      writeFileSync(out, mail.html.replace('cid:sepia-logo', resolve(import.meta.dirname, '../marketing/assets/logo.png')))
      writeFileSync(out.replace(/\.html$/, '.txt'), `Subject: ${mail.subject}\n\n${mail.text}`)
      console.log(`${campaign.id}: "${mail.subject}"\n  ${out}\n  ${out.replace(/\.html$/, '.txt')}`)
      break
    }
    case 'test': {
      const to = flag('to')
      if (!file || !to) usage()
      const campaign = loadCampaign(at(file))
      const r = await sendTest(deps, campaign, to)
      console.log(`test of ${campaign.id} sent to ${to} (${deps.marketingMail?.config.provider}, message ${r.messageId})`)
      break
    }
    case 'send': {
      const segment = flag('segment') ?? ''
      if (!file || !isSegment(segment)) usage()
      const campaign = loadCampaign(at(file))
      const confirm = has('confirm')
      const report = await sendCampaign(deps, campaign, {
        segment,
        confirm,
        onProgress: (n, total) => {
          if (n % 50 === 0 || n === total) process.stdout.write(`  ${n}/${total}\n`)
        },
      })
      console.log(`${campaign.id} → ${segment}${report.dryRun ? ' (dry run)' : ''}
  in segment now:          ${report.inSegment}
  already sent this one:   ${report.alreadySent}
  emailed in last 3 days:  ${report.tooSoon}
  ${report.dryRun ? 'would send:' : 'tried:     '}              ${report.toSend}`)
      if (!report.dryRun) console.log(`  sent: ${report.sent}  failed: ${report.failed}  skipped: ${report.skipped}`)
      if (report.postalAddressMissing) console.log('  ! COMPANY_POSTAL_ADDRESS is empty: sending will refuse until it is set')
      if (report.dryRun) console.log(`\nNothing was sent. Add --confirm to send to ${report.toSend} ${report.toSend === 1 ? 'account' : 'accounts'}.`)
      break
    }
    case 'segments': {
      for (const s of SEGMENTS) console.log(`${s.padEnd(18)} ${(await selectSegment(deps, s)).length}`)
      if (deps.env.billingMode === 'beta' && !deps.env.marketing.betaFreeSegment) console.log('(BILLING_MODE=beta: everyone counts as paid, so free_not_upgraded is empty)')
      break
    }
    case 'status': {
      if (!file) usage()
      const c = await deps.store.getCampaign(file)
      if (!c) throw new CampaignError(`no campaign ${file} has been sent`)
      const sends = await deps.store.listSends(c.id)
      const by = (s: string) => sends.filter((x) => x.status === s).length
      console.log(`${c.id} (${c.kind}) "${c.subject}" segment ${c.segment ?? '-'}\n  sent ${by('sent')}  failed ${by('failed')}  in flight ${by('sending')}  last ${c.lastSentAt ? new Date(c.lastSentAt).toISOString() : '-'}`)
      break
    }
    default:
      usage()
  }
} catch (err) {
  if (err instanceof CampaignError || err instanceof MarketingConfigError) console.error(`marketing: ${err.message}`)
  else console.error(err)
  process.exitCode = 1
} finally {
  await deps.close()
}
