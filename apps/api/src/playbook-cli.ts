// Operator commands for the broker playbook (docs/playbook.md). About companies only: nothing here shows a customer.
//
//   pnpm --filter @sepia/api playbook sync                          take over what the catalog and the repository say today
//   pnpm --filter @sepia/api playbook show <broker:id | ps:id>      everything known about one company, with every standing
//   pnpm --filter @sepia/api playbook history <broker:id | ps:id>   what changed, newest first
//   pnpm --filter @sepia/api playbook waiting                       what waits for you, what is doubted, what is old
//   pnpm --filter @sepia/api playbook approve <fact id> [reason]
//   pnpm --filter @sepia/api playbook decline <fact id> [reason]    it stays away, whoever brings it again
//   pnpm --filter @sepia/api playbook approaches [broker:id]        what the strategist proposed, and how it did
//        approve and decline take the id of an approach too: use it for nearly all from now on, or stop it for good
//   pnpm --filter @sepia/api playbook recipes [broker:id | ps:id]   forms that code sends by itself, and how they do
//        approve, decline and erase take the id of one: use it again, stop it for good, take it out
//   pnpm --filter @sepia/api playbook erase <fact id>               out for good, its text in the history too
//   pnpm --filter @sepia/api playbook add <broker:id | ps:id> <kind> '<value as JSON>' [reason]
//   pnpm --filter @sepia/api playbook import <file.json>            researched facts, each checked
//   pnpm --filter @sepia/api playbook export [file.json] [--learned]
//        trusted facts read on public pages; without a file, into packages/broker-data/data/playbook.json.
//        --learned: also what only customers' cases taught, and what you added. Nothing in it names a customer, but
//        decide for yourself before you publish it. It needs a file of its own.

import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLAYBOOK_KINDS, PLAYBOOK_SUBJECT, type PlaybookKind, type PlaybookSubject } from '@sepia/core'
import { playbookText, type PlaybookApproach, type PlaybookFact, type PlaybookNoted, type PlaybookRecipe } from '@sepia/contracts'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { syncPlaybook } from './playbook.ts'
import { createDeps } from './wiring.ts'

class Usage extends Error {}
const usage = (): never => {
  throw new Usage('Usage: playbook sync | waiting | show|history <broker:id | ps:id> | approve|decline <fact id> [reason] | approaches [broker:id] | approve|decline <approach id> | recipes [broker:id | ps:id] | approve|decline|erase <recipe id> | erase <fact id> | add <broker:id | ps:id> <kind> \'<value as JSON>\' [reason] | import <file.json> | export [file.json] [--learned]')
}
const REPO_FILE = fileURLToPath(new URL('../../../packages/broker-data/data/playbook.json', import.meta.url))
// pnpm runs this in apps/api: a file is meant from where the command was typed.
const path = (p: string) => (isAbsolute(p) ? p : join(process.env.INIT_CWD ?? process.cwd(), p))
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const line = (f: PlaybookFact) =>
  `  ${f.id}  ${f.standing.padEnd(9)} ${f.subject} ${f.kind} ${JSON.stringify(f.value)}\n      from ${f.sources.join(', ') || 'another install'}; ${f.customers} ${f.customers === 1 ? 'customer' : 'customers'}, for it ${f.confirmed}, against it ${f.contradicted}; last seen ${day(f.lastSeenAt)}${f.stale ? ' (old)' : ''}${f.page ? `; ${f.page}` : ''}`
const arm = (a: PlaybookApproach['tried']) => (a.n ? `${a.points} of ${a.n} ended well${a.days === null ? '' : `, in about ${a.days} days`}` : 'none ended yet')
const approach = (a: PlaybookApproach) =>
  `  ${a.id}  ${a.status} ${a.subject}: ${a.says}\n      because: ${a.reason}\n      with it: ${arm(a.tried)}; the usual way since then: ${arm(a.before)}; since ${day(a.createdAt)}${a.ended ? `, ended: ${a.ended.replace(/_/g, ' ')}` : ''}\n      rests on ${a.evidence.join(', ')}`

const recipe = (r: PlaybookRecipe) =>
  `  ${r.id}  ${r.status}${r.ended ? ` (${r.ended})` : ''} ${r.subject} ${r.address}\n      ${r.says}\n      sent ${r.proven} ${r.proven === 1 ? 'form' : 'forms'}, the last on ${day(r.provenAt)}; learned ${day(r.learnedAt)}, for ${r.asker}${r.failed ? `; did not get through ${r.failed} in a row${r.why ? ` (${r.why.replace(/_/g, ' ')})` : ''}` : ''}`

loadDotEnv()
const args = process.argv.slice(2)
const learned = args.includes('--learned')
const [command, first, ...rest] = args.filter((a) => a !== '--learned')
const deps = createDeps(process.env, { log: createLogger({ service: 'playbook-cli' }, 'warn') })
const { playbook } = deps
const subject = (): PlaybookSubject => (first && PLAYBOOK_SUBJECT.test(first) ? (first as PlaybookSubject) : usage())
const by = (reason: string[]) => ({ who: 'operator (command line)', ...(reason.length ? { reason: reason.join(' ') } : {}) })
const told = (r: PlaybookNoted) => {
  console.log(r.ok ? `${r.factId} is ${r.standing}.` : `Not taken: ${r.say}`)
  if (!r.ok) process.exitCode = 1
}
try {
  if (!deps.env.playbook.on) throw new Error('The playbook is off (PLAYBOOK=off).')
  if (command === 'sync') console.log(JSON.stringify(await syncPlaybook(deps)))
  else if (command === 'show') {
    const [agents, all] = await Promise.all([playbook.read(subject()), playbook.readAll(subject())])
    if (!agents || !all) throw new Error(`Nobody knows a company ${first}.`)
    console.log(`What agents read:\n\n${playbookText(agents)}\n\nEvery fact:\n${all.facts.map(line).join('\n') || '  none'}`)
  } else if (command === 'history') {
    for (const h of await playbook.history(subject())) console.log(`${new Date(h.at).toISOString()}  ${h.what}  ${h.kind} ${h.value ? JSON.stringify(h.value) : h.kind === 'recipe' ? h.factId : '(erased)'}  ${h.before ?? 'new'} -> ${h.after ?? 'gone'}${h.source ? `  ${h.source}` : ''}${h.who ? `  ${h.who}` : ''}${h.reason ? `: ${h.reason}` : ''}`)
  } else if (command === 'waiting') {
    const { proposed, doubtful, due } = await playbook.attention()
    for (const [title, facts] of [['Proposed: one customer\'s case, or waiting for you', proposed], ['Doubted: cases speak against it', doubtful], ['Old: due to be read again', due]] as const) console.log(`${title} (${facts.length})\n${facts.map(line).join('\n')}`)
  } else if (command === 'approaches') {
    const all = await playbook.approaches(first ? subject() : undefined)
    console.log(all.map(approach).join('\n') || (first ? 'None so far: everything goes the usual way.' : 'None is on trial or in use.'))
  } else if ((command === 'approve' || command === 'decline') && first?.startsWith('pba_')) {
    const a = await playbook.decideApproach(first, command, by([]))
    if (!a) throw new Error(`No approach ${first}.`)
    console.log(approach(a))
  } else if (command === 'recipes') {
    const all = await playbook.recipes(first ? subject() : undefined)
    console.log(all.map(recipe).join('\n') || 'None in use: a model fills in the form.')
  } else if ((command === 'approve' || command === 'decline') && first?.startsWith('pbr_')) {
    const r = await playbook.decideRecipe(first, command, by(rest))
    if (!r) throw new Error(`No recipe ${first}.`)
    console.log(recipe(r))
  } else if (command === 'erase' && first?.startsWith('pbr_')) {
    if (!(await playbook.eraseRecipe(first, by([])))) throw new Error(`No recipe ${first}.`)
    console.log('Erased.')
  } else if (command === 'approve' || command === 'decline') {
    const f = await playbook.decide(first ?? usage(), command, by(rest))
    if (!f) throw new Error(`No fact ${first}.`)
    console.log(line(f))
  } else if (command === 'erase') {
    if (!(await playbook.erase(first ?? usage(), by([])))) throw new Error(`No fact ${first}.`)
    console.log('Erased. The history keeps that there was a fact, and not what it said.')
  } else if (command === 'add') {
    const [kind, value, ...reason] = rest
    if (!value || !(PLAYBOOK_KINDS as readonly string[]).includes(kind ?? '')) usage()
    told(await playbook.add({ subject: subject(), kind: kind as PlaybookKind, value: JSON.parse(value!) as Record<string, unknown> }, by(reason)))
  } else if (command === 'import') {
    const r = await playbook.research(JSON.parse(await readFile(path(first ?? usage()), 'utf8')))
    console.log(`${r.added} added, ${r.confirmed} already known, ${r.refused.length} refused.`)
    for (const x of r.refused) console.log(`  #${x.index} ${x.subject} ${x.kind}: ${x.say}`)
    if (r.refused.length) process.exitCode = 1
  } else if (command === 'export') {
    if (learned && !first) throw new Error('What was learned from cases is never written into the repository. Name a file: playbook export learned.json --learned')
    const file = await playbook.exportFile({ learned })
    const to = first ? path(first) : REPO_FILE
    await writeFile(to, JSON.stringify(file, null, 1) + '\n')
    console.log(`${file.facts.length} facts from public pages${file.learned ? ` and ${file.learned.length} learned ones` : ''} written to ${to}`)
  } else usage()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await deps.close()
}
