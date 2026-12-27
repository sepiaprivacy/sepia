// Words for the ink, shared by the pages that show a person's own name among made-up records.

import type { RequestRow } from '@sepia/contracts'
import { brandName } from '../lib/format'

/** The caption under every picture of records: nobody may take one of them for a finding. */
export const MADE_UP = 'Every record here is made up.'
/** Once a name stands among them. The short one is for a phone's small panel. */
export const MADE_UP_BUT_YOURS = (theirs: boolean, room: boolean) => (room ? `${theirs ? 'The' : 'Your'} name is drawn on this device. The other records are made up.` : 'Every other record is made up.')

/** A name as it stands in a record: in capitals, in the order it was typed. Which part is the surname is not ours to guess. */
export const inkName = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 60)

/** The companies whose letter has been sent, first one first, as far as the server says so. Nothing is struck through for any other reason. */
export const lettersGone = (requests: readonly RequestRow[] | undefined, now: number) =>
  (requests ?? [])
    .filter((r) => r.channel === 'email' && r.sentAt !== null && r.sentAt <= now)
    .sort((a, b) => a.sentAt! - b.sentAt!)
    .map((r) => brandName(r.broker))
