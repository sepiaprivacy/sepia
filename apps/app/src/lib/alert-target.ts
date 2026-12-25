/**
 * Whose card an alert is about. It says only "something needs you" and carries the card's id: no name, and not whose it
 * is. Somebody who manages a child's profile gets alerts for both, so the card is looked for in the open profile first
 * and then in the others they manage. undefined: in none of them (answered meanwhile, or no connection).
 *
 * `has` asks the server for the card in one profile (null: one's own).
 */
export async function profileOf(open: string | null, others: readonly (string | null)[], has: (profile: string | null) => Promise<boolean>): Promise<string | null | undefined> {
  for (const p of [open, ...others.filter((x) => x !== open)]) if (await has(p).catch(() => false)) return p
  return undefined
}
