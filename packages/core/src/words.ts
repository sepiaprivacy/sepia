// Plain words for what a person reads: what a reply said, what became of the request, a company's everyday name.
// Fixed reply kinds and states are for code and for the model; none of them is shown to a person as it is written.

import type { ReplyKind, RequestState } from './types.ts'

/** What a broker's reply said, to finish "They replied: ...". Neutral about whose data it is (a child's, a parent's). */
export const REPLY_WORDS: Record<ReplyKind, string> = {
  deleted: 'the data is deleted',
  no_record: 'they found no record',
  opted_out: 'they stopped the sale of the data, without saying it is deleted',
  acknowledged: 'they received the request',
  extension: 'they need more time',
  wants_form: 'they want their web form used',
  wants_id: 'they want an ID document',
  wants_authorization: 'they want to see the signed authorization',
  wants_more_info: 'they want more information',
  not_a_broker: 'they say they are not a data broker',
  refused: 'they refused',
  verify_link: 'they want the request confirmed with a link',
  auto_reply: 'an automatic reply',
  unclear: 'not clear what it means',
}

/**
 * What a request is now, after a reply, in a sentence. Empty where the reply itself says it all, and for the complaint
 * packet, which `tellOutcomes` (@sepia/agent) names together with its regulator.
 */
export const STATE_WORDS: Record<RequestState, string> = {
  draft: '',
  sent: '',
  acknowledged: '',
  answered: '',
  form_needed: 'Your agent fills in their web form next.',
  verify_needed: 'Your agent opens their confirmation link next.',
  stuck: 'Sepia could not finish this one.',
  complaint_ready: '',
  complaint_filed: 'The request is closed: you filed a complaint.',
  bounced: 'The request is closed: their address does not take mail.',
  deleted: 'The request is closed as deleted.',
  opted_out: 'The request is closed as opted out.',
  no_record: 'The request is closed as "no record found".',
  no_answer: 'The request is closed without an answer.',
  refused: 'The request is closed: they refused.',
  not_a_broker: 'The request is closed.',
  skipped: 'The request is closed.',
}

/** "BeenVerified, LLC and its subsidiaries and affiliates" -> "BeenVerified": the name people know, never for a letter. */
export function shortName(name: string): string {
  const cut = name
    .replace(/\s+and its (subsidiaries|affiliates).*$/i, '')
    .replace(/,?\s+(LLC|L\.L\.C\.|Inc\.?|Incorporated|Corp\.?|Corporation|Ltd\.?|Limited|LP|L\.P\.|Co\.|Company|Holdings|Technologies|sp\. z o\.o\.)\b\.?/gi, '')
    .replace(/[,\s]+$/, '')
    .trim()
  return cut || name
}

/** A company name that ends in a full stop ("NumLookup LLC.") closes a sentence once, not twice. "..." is left alone. */
export const oneFullStop = (text: string): string => text.replace(/(?<!\.)\.\.(?!\.)/g, '.')
