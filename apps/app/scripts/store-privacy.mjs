#!/usr/bin/env node
// Writes store/privacy.md, the answers for App Store Connect "App Privacy" and Google Play "Data safety", from
// store/privacy.json. test/store.test.ts fails when the file is not what this writes.
//
//   node apps/app/scripts/store-privacy.mjs

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STORE = join(import.meta.dirname, '..', 'store')
const APPLE_PURPOSE = { AppFunctionality: 'App Functionality', Analytics: 'Analytics', DeveloperAdvertising: "Developer's Advertising or Marketing" }

export function privacyAnswers(p) {
  const yes = (b) => (b ? 'yes' : 'no')
  return `<!-- Written by apps/app/scripts/store-privacy.mjs from privacy.json. Change that file, not this one. -->
# The privacy answers for both stores

Type these into the two forms. They describe the hosted service at sepiaprivacy.com. Somebody who publishes their own copy of
the app answers for their own.

## App Store Connect: App Privacy

Definitions: [App privacy details](https://developer.apple.com/app-store/app-privacy-details/).

- Do you or your third-party partners collect data from this app? **Yes**
- Privacy policy: https://sepiaprivacy.com/privacy
- Privacy choices: https://sepiaprivacy.com/delete-account
- Every type below: linked to the user's identity **yes**, used for tracking **no**.

| Data type | Purposes | What it is here |
|---|---|---|
${p.types.map((t) => `| ${t.apple.label} | ${t.apple.purposes.map((x) => APPLE_PURPOSE[x]).join(', ')} | ${t.what} |`).join('\n')}

"Developer's Advertising or Marketing" is there because of one thing: a person who ticks a box gets an occasional product email.

**Tracking: no.** No advertising, no advertising identifier, no analytics library, no list of tracking domains. One sentence of
Apple's definition needs an answer ready: tracking also "refers to sharing user or device data with data brokers"
([User privacy and data use](https://developer.apple.com/app-store/user-privacy-and-data-use/)). Sepia writes to data brokers for
one purpose, at the person's written request: to have them delete that person. It is a legal request about the person's own
record, not data given to a broker to use. The review notes say so in plain words. If App Review reads the sentence more
strictly, the answer is not to argue by silence: docs/store-review.md says what changes then.

## Google Play: Data safety

Definitions: [Provide information for the Data safety section](https://support.google.com/googleplay/android-developer/answer/10787469).

- Does your app collect or share any of the required user data types? **Yes**
- Is all of the user data collected by your app encrypted in transit? **Yes**
- Which ways to create an account does your app support? **Other: a link sent by email** (no username and password)
- Delete account URL: https://sepiaprivacy.com/delete-account
- Can users ask for some of their data to be deleted without deleting the account? **Yes**: single emails, details, listings and
  people they manage, in the app
- Processed ephemerally: **no**, for every type.

| Data type | Collected | Shared | Required or optional | Purposes |
|---|---|---|---|---|
${p.types.map((t) => `| ${t.google.label} | yes | ${yes(t.google.shared)} | ${t.google.optional ? 'optional' : 'required'} | ${t.google.purposes.join(', ')} |`).join('\n')}

**Shared: yes, on purpose.** Google does not count a transfer the person asked for after a clear disclosure, and every letter is
one. We say yes all the same, because brokers and people-search sites do get these details and nobody should learn it later.
Companies that work for us (${Object.entries(p.recipients)
    .filter(([, how]) => how === 'processor')
    .map(([who]) => who.replace('Our own email provider', 'our email provider'))
    .join(', ')}) are service providers, which Google does not count as sharing.

## Not declared, and why

${p.notDeclared.map((n) => `- **${n.label}.** ${n.why}`).join('\n')}
`
}

export const readPrivacy = () => JSON.parse(readFileSync(join(STORE, 'privacy.json'), 'utf8'))

if (process.argv[1] === import.meta.filename) {
  writeFileSync(join(STORE, 'privacy.md'), privacyAnswers(readPrivacy()))
  console.log('wrote apps/app/store/privacy.md')
}
