// Words for the ink, shared by the pages that show a person's own name among made-up records.

import type { JurisdictionId } from '@sepia/core'
import type { RequestRow } from '@sepia/contracts'
import { LETTER_COUNTS } from '../data/letterCompanies'
import { brandName } from '../lib/format'
import { showsRecords, type Scene } from './scene'

/** The caption of every picture of records: nobody may take one of them for a finding. */
export const MADE_UP = 'Every record here is made up.'
const MADE_UP_BUT_THIS = 'Every other record is made up.'
/** The same where there is room to say whose name stands among them. */
export const MADE_UP_BUT_YOURS = (theirs: boolean) => `${theirs ? 'The' : 'Your'} name is drawn on this device. The other records are made up.`

/** What a picture must say about itself. The frame says it, so that no page can forget to. */
export const captionOf = (s: Scene): string | null => (!showsRecords(s) ? null : s.kind === 'line' && s.text ? MADE_UP_BUT_THIS : MADE_UP)

/** A name as it stands in a record: in capitals, in the order it was typed. Which part is the surname is not ours to guess. */
export const inkName = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 60)

/** What the audit is given to search for, as it is sent (startScan): the name, the city and the state. A country is not. */
export const searchedFor = (p: { legalName: string; city: string; region: string | null }) => [p.legalName.trim().replace(/\s+/g, ' '), p.city.trim(), p.region].filter(Boolean).join(', ')

/** Beside the globe of companies: how many take a letter by email for somebody who lives there. */
export const lettersTo = (place: JurisdictionId | null) => (place ? { label: 'Companies that take a letter by email', value: String(LETTER_COUNTS[place]) } : undefined)

/** The companies whose letter has been sent, first one first, as far as the server says so. Nothing is struck through for any other reason. */
export const lettersGone = (requests: readonly RequestRow[] | undefined, now: number) =>
  (requests ?? [])
    .filter((r) => r.channel === 'email' && r.sentAt !== null && r.sentAt <= now)
    .sort((a, b) => a.sentAt! - b.sentAt!)
    .map((r) => brandName(r.broker))
