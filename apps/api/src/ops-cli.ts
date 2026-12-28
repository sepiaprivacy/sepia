// Operator commands for running the service (docs/deploy.md, "When something is wrong").
//
//   pnpm --filter @sepia/api ops status                    what the health check sees right now, and the hold switch
//   pnpm --filter @sepia/api ops check                     run the health check now and email OPERATOR_EMAIL
//   pnpm --filter @sepia/api ops hold-letters on [reason]  hold every outgoing letter and form; inbound mail still arrives
//   pnpm --filter @sepia/api ops hold-letters off          let them go again and wake every active customer
//   pnpm --filter @sepia/api ops investigator stop [reason] stop the investigator for everybody now, INVESTIGATOR_ALLOW included
//   pnpm --filter @sepia/api ops investigator start        let it work again, for whom the settings say
//   pnpm --filter @sepia/api ops retention                 run the retention job now (docs/retention.md)
//   pnpm --filter @sepia/api ops tombstones                print the keyed hashes of deleted profiles (before a restore)
//   pnpm --filter @sepia/api ops redo-deletions <file>     after a restore: delete again who was deleted since the backup
//   pnpm --filter @sepia/api ops encrypt-existing          once per release that encrypts more columns: encrypt old rows
//   pnpm --filter @sepia/api ops web-sales [open]          web sales Stripe did not sell for us; open: let the web sell again
//   pnpm --filter @sepia/api ops clear-stop <profile id>   lift a managed adult's own stop, only when they ask you to
//
// Prints counts, times and queue names. Never a customer.

import { readFile } from 'node:fs/promises'
import { allowAgainByPerson } from './authorization.ts'
import { startInvestigator, stopInvestigator } from './case-work.ts'
import { loadDotEnv } from './env.ts'
import { investigatorPossible, investigatorStop } from './investigator.ts'
import { createLogger } from './log.ts'
import { checkOps, OUTBOUND_PAUSED_KEY, runOpsCheck, setOutboundPaused } from './ops.ts'
import { formatTombstones, parseTombstones, redoDeletions } from './restore.ts'
import { runRetention } from './retention.ts'
import { openWebSales, webClosed, webSales } from './stripe.ts'
import { createDeps } from './wiring.ts'

function usage(): never {
  console.error('usage: ops status | check | hold-letters on [reason] | hold-letters off | investigator stop [reason] | investigator start | retention | tombstones | redo-deletions <file> | encrypt-existing | web-sales [open] | clear-stop <profile id>')
  process.exit(2)
}

loadDotEnv()
const [command, arg, ...rest] = process.argv.slice(2)
if (!command) usage()
const deps = createDeps(process.env, { log: createLogger({ service: 'ops-cli' }, 'warn') })
try {
  if (command === 'status') {
    const alerts = await checkOps(deps)
    const hold = (await deps.store.getOpsState(OUTBOUND_PAUSED_KEY))?.value
    console.log(`Outgoing letters: ${(await deps.outbound.paused()) ? `ON HOLD${typeof hold?.reason === 'string' && hold.reason ? ` (${hold.reason})` : ''}` : (await deps.outbound.lettersWait()) ? 'WAITING (the email plan is nearly used up; replies, forms and opt-outs go on)' : 'going out'}`)
    const stop = await investigatorStop(deps)
    const { mode, allow } = deps.env.investigator
    console.log(`Investigator: ${stop?.on ? `STOPPED FOR EVERYBODY${stop.reason ? ` (${stop.reason})` : ''}` : `${mode}${mode !== 'on' && allow.length ? `, and on for ${allow.length} ${allow.length === 1 ? 'entry' : 'entries'} of INVESTIGATOR_ALLOW` : ''}`}`)
    if (deps.env.mailPlanPerMonth) console.log(`Email this month: ${(await deps.store.mailSent()).n} of ${deps.env.mailPlanPerMonth}`)
    console.log(`Alerts go to: ${deps.env.operatorEmail ?? 'nobody (OPERATOR_EMAIL is not set)'}`)
    console.log(alerts.length ? alerts.map((a) => `- ${a.title}\n  ${a.detail}`).join('\n') : 'Every check passes.')
    if (alerts.length) process.exitCode = 1
  } else if (command === 'check') {
    const { alerts, emailed } = await runOpsCheck(deps)
    console.log(`${alerts.length} alert${alerts.length === 1 ? '' : 's'}; ${emailed ? `emailed ${deps.env.operatorEmail}` : 'no email sent (nothing new, or OPERATOR_EMAIL is not set)'}`)
  } else if (command === 'hold-letters') {
    if (arg !== 'on' && arg !== 'off') usage()
    // Clearing the hold queues a turn for every active customer, which needs the job queue.
    await deps.jobs.start()
    const { woken, released } = await setOutboundPaused(deps, arg === 'on', rest.join(' '))
    console.log(
      arg === 'on'
        ? 'Outgoing letters and forms are held. Inbound mail is still received and stored. The running API obeys within 5 seconds; a turn already running stops before its next step.'
        : `Outgoing letters and forms go out again. ${released} turns that were held back are queued again and ${woken} active customers are being woken.`,
    )
  } else if (command === 'investigator') {
    if (arg !== 'stop' && arg !== 'start') usage()
    // Both queue work: open removals go to the agent's turns, or back to the case.
    await deps.jobs.start()
    if (arg === 'stop') {
      const r = await stopInvestigator(deps, rest.join(' '))
      console.log(
        `The investigator is stopped for everybody, also for accounts on INVESTIGATOR_ALLOW. ${r.rounds} open rounds ended and ${r.called} waiting steps were called off.` +
          `${r.left ? ` ${r.left} rounds end with their next step.` : ''}${r.running ? ` ${r.running} steps were running: a form that is in the browser already ends by itself, nothing else goes out.` : ''}` +
          ' Searches and removals go on without it. It stays stopped, also over a restart, until: ops investigator start',
      )
    } else {
      const woken = await startInvestigator(deps)
      console.log(investigatorPossible(deps.env) ? `The investigator may work again, for whom INVESTIGATOR and INVESTIGATOR_ALLOW say. ${woken} people with open removals were woken. Rounds that were ended do not go on: new ones open on their day.` : 'The stop is lifted. The investigator stays off: INVESTIGATOR is off and INVESTIGATOR_ALLOW is empty.')
    }
  } else if (command === 'retention') {
    await deps.jobs.start()
    console.log(JSON.stringify(await runRetention(deps)))
  } else if (command === 'tombstones') {
    const file = formatTombstones({ mailboxes: await deps.store.listMailboxTombstones(), profiles: await deps.store.listDeletedProfileHashes() })
    if (file) console.log(file)
  } else if (command === 'redo-deletions') {
    if (!arg) usage()
    const hashes = parseTombstones(await readFile(arg, 'utf8'))
    await deps.jobs.start()
    const { profiles } = await redoDeletions(deps, hashes)
    console.log(`${hashes.profiles.length} deleted profiles and ${hashes.mailboxes.length} deleted mailboxes in the file; ${profiles} profiles were back in this database and are deleted again.`)
  } else if (command === 'encrypt-existing') {
    console.log(JSON.stringify(await deps.store.encryptExisting()))
  } else if (command === 'web-sales') {
    if (arg && arg !== 'open') usage()
    if (arg === 'open') await openWebSales(deps)
    const { ordinary } = await webSales(deps)
    console.log(ordinary.length ? `Sold as ordinary Stripe sales (the sales tax is ours):\n${ordinary.map((s) => `- ${s.id}, ${new Date(s.at).toISOString()}`).join('\n')}` : 'No ordinary sale was found.')
    console.log(`The web ${(await webClosed(deps)) ? `sells nothing${deps.env.stripeCheckKey ? ' until: ops web-sales open' : ': STRIPE_CHECK_KEY is not set'}` : 'may sell'}.`)
  } else if (command === 'clear-stop') {
    if (!arg) usage()
    console.log((await allowAgainByPerson(deps, arg, 'operator')) ? 'The stop is lifted. Nothing is sent until the authorization is signed again.' : 'No stop stands on that profile.')
  } else usage()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await deps.close()
}
