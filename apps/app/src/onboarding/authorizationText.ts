import { LAWS, type JurisdictionId } from '@sepia/core'
import { longDate } from '../lib/format'

/**
 * The one-page authorization shown before signing (cloud mode). Counsel must review it before launch, like
 * packages/core's letters. It should move to the API (versioned, stored with the signature); see the README.
 */
export function authorizationText(legalName: string, jurisdiction: JurisdictionId | null, now = Date.now()): string {
  const law = LAWS[jurisdiction ?? 'us-other']
  const under = law.binding ? `the ${law.name} and other privacy laws that apply to me` : 'applicable privacy and consumer protection laws'
  return [
    'AUTHORIZATION OF AN AUTHORIZED AGENT',
    '',
    `I, ${legalName || '[your full legal name]'}, authorize Sepia Privacy to act as my authorized agent under ${under}, for the purpose of asking businesses that collect, sell or share personal information (data brokers) to delete my personal information and to stop selling or sharing it.`,
    '',
    'Sepia Privacy may, in my name:',
    '1. Send deletion and opt-out requests, reminders and final notices, using fixed letter templates, from a private mailbox it hosts for me.',
    '2. Receive and read replies sent to that mailbox, and answer them.',
    '3. Fill in businesses’ request forms with the details I have given it.',
    '4. Confirm requests through verification links the business sends to that mailbox, when the link is on the business’s own website.',
    '5. Prepare complaints to the relevant regulator about requests that are refused or ignored, for my approval.',
    '',
    'Sepia Privacy will not:',
    '• Send or upload any identity document, or ask me for one.',
    '• Use details I have not given it, or share my details for any other purpose.',
    '',
    'I can see everything done for me in the app, pause it at any time, and revoke this authorization in Settings, which stops all new requests.',
    '',
    `Signed electronically by ${legalName || '[your full legal name]'} on ${longDate(now)}.`,
  ].join('\n')
}
