// Operator commands for access codes (docs/billing.md "Access codes"): free access to a plan for a set time.
//
//   pnpm --filter @sepia/api codes create --people N --uses N --days D [--label TEXT] [--code WORD] [--until YYYY-MM-DD]
//   pnpm --filter @sepia/api codes list                 uses left, who has a plan now (a count), last day, worst-case AI cost
//   pnpm --filter @sepia/api codes disable <code id>    no further use; plans it gave go on until their day
//   pnpm --filter @sepia/api codes revoke <code id>     the same, and end every plan it gave now (each person is told)
//
// --people: how many the plan covers, 1 to 10. The old spelling still works: --plan sepia is one person, --plan family four.
//
// A code is printed once, when it is made: only a keyed hash of it is stored. Prints counts and dates, never a customer.

import { parseArgs } from 'node:util'
import { planName } from '@sepia/contracts'
import { MAX_PEOPLE, peopleOf } from '@sepia/core'
import { readConfig } from '@sepia/agent'
import { normalizeAccessCode } from '@sepia/db'
import { MAX_DAYS, MAX_USES, MIN_CHOSEN, randomCode, revokeCode, usesLeft, worstCaseUsd } from './access-codes.ts'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { createDeps } from './wiring.ts'

const DAY = 86_400_000
/** Without --until a code stops working after this many days, so a forgotten one does not stay open. */
const OPEN_DAYS = 90

class Usage extends Error {}
const USAGE = 'usage: codes create --people N --uses N --days D [--label TEXT] [--code WORD] [--until YYYY-MM-DD] | list | disable <code id> | revoke <code id>'

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const usd = (n: number | null) => (n === null ? 'no limit (no spend cap is set)' : `$${n.toFixed(2)}`)

function whole(name: string, value: string | undefined, max: number): number {
  const n = Number(value)
  if (!value || !/^\d+$/.test(value) || n < 1 || n > max) throw new Usage(`--${name} must be a whole number from 1 to ${max}`)
  return n
}

/** The end of the last day (UTC) the code can be used. */
function untilOf(value: string | undefined, now: number): number {
  if (value === undefined) return Date.parse(`${day(now + OPEN_DAYS * DAY)}T00:00:00Z`) + DAY
  const t = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  if (Number.isNaN(t) || day(t) !== value) throw new Usage('--until must be a day like 2027-03-31')
  if (t + DAY <= now) throw new Usage('--until is in the past')
  return t + DAY
}

const [command, ...rest] = process.argv.slice(2)
if (!command) {
  console.error(USAGE)
  process.exit(2)
}
loadDotEnv()
const deps = createDeps(process.env, { log: createLogger({ service: 'codes-cli' }, 'warn') })
try {
  const { store, env } = deps
  const caps = readConfig(env.raw).caps
  if (command === 'create') {
    const { values: v } = parseArgs({ args: rest, options: { people: { type: 'string' }, plan: { type: 'string' }, uses: { type: 'string' }, days: { type: 'string' }, label: { type: 'string' }, code: { type: 'string' }, until: { type: 'string' } } })
    if ((v.people === undefined) === (v.plan === undefined)) throw new Usage(`--people is needed: how many the plan covers, from 1 to ${MAX_PEOPLE}`)
    if (v.plan !== undefined && v.plan !== 'sepia' && v.plan !== 'family') throw new Usage(`--plan is the old spelling and takes only sepia (one person) or family (four). Use --people 1 to ${MAX_PEOPLE}`)
    const people = v.plan === undefined ? whole('people', v.people, MAX_PEOPLE) : peopleOf(v.plan)
    const now = Date.now()
    const maxUses = whole('uses', v.uses, MAX_USES)
    const days = whole('days', v.days, MAX_DAYS)
    const redeemUntil = untilOf(v.until, now)
    if (v.code !== undefined && normalizeAccessCode(v.code).length < MIN_CHOSEN) throw new Usage(`--code must have at least ${MIN_CHOSEN} letters or digits: a short word is easy to guess`)
    const code = v.code?.trim() ?? randomCode()
    const made = await store.createAccessCode({ code, label: v.label?.trim() || null, plan: 'sepia', people, days, maxUses, redeemUntil })
    console.log(`Code: ${code}`)
    console.log('This is the only time it is shown. Only a hash of it is stored.')
    console.log(`Link: ${env.appUrl}/register?code=${encodeURIComponent(code)}`)
    console.log(`${made.id}: ${planName(made.people)}, free for ${days} days from the day it is used, ${maxUses} ${maxUses === 1 ? 'use' : 'uses'}, last day ${day(redeemUntil - 1)} (UTC).`)
    console.log(`Worst case for AI work if every use is taken: ${usd(worstCaseUsd(made, maxUses, caps))}.`)
    if (v.code !== undefined) console.log('You chose the word yourself, so it can be guessed. Keep the number of uses small.')
    if (await deps.outbound.lettersWait()) console.log('Letters are on hold now, and the days of a code run from the day it is used, also while letters wait. Give enough days, or hand the code out when letters are about to start.')
    if (env.billingMode !== 'live') console.log('BILLING_MODE is not live: every account has every plan now, and codes cannot be used until it is.')
  } else if (command === 'list') {
    const all = await store.listAccessCodes()
    for (const c of all) {
      const left = usesLeft(c)
      const state = c.disabledAt !== null ? `disabled ${day(c.disabledAt)}` : Date.now() >= c.redeemUntil ? `expired ${day(c.redeemUntil - 1)}` : `last day ${day(c.redeemUntil - 1)}`
      console.log(`${c.id}  ${planName(c.people)}, ${c.days} days${c.label ? `  "${c.label}"` : ''}`)
      console.log(`    ${left} of ${c.maxUses} uses left, ${c.active} with a plan from it now, ${state}, worst-case AI cost of the uses left ${usd(worstCaseUsd(c, left, caps))}`)
    }
    console.log(`${all.length} ${all.length === 1 ? 'code' : 'codes'}`)
  } else if (command === 'disable') {
    if (!rest[0]) throw new Usage(USAGE)
    if (!(await store.disableAccessCode(rest[0]))) throw new Error('No such code. See: codes list')
    console.log('Disabled. Nobody can use it any more. Plans it already gave go on until their day.')
  } else if (command === 'revoke') {
    if (!rest[0]) throw new Usage(USAGE)
    // Ending a plan can give a household its own plan back and wake its agent, which needs the job queue.
    await deps.jobs.start()
    const n = await revokeCode(deps, rest[0])
    if (n === null) throw new Error('No such code. See: codes list')
    console.log(`Disabled, and ${n} ${n === 1 ? 'plan' : 'plans'} from it ended now. Nothing already done is undone, and each person was told.`)
  } else throw new Usage(USAGE)
} catch (err) {
  const code = (err as { code?: string }).code
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = err instanceof Usage || code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1
} finally {
  await deps.close()
}
