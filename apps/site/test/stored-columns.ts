// Every text and JSON column in the database, sorted by what the security page says about it. The honesty test reads
// the schema and fails when a column is missing here, so a new column cannot be stored without someone deciding
// whether the page's "encrypted" list or its "not encrypted" list has to change.
//
// To add a column: if the code encrypts it, add it to ENCRYPTED with the line that does so. If it holds something
// about a person in the clear, add it to PLAIN_PERSONAL with the words of the line in lib/security.ts `notEncrypted`
// that covers it, and write that line if there is none. Only ids, enums, keys, hashes and operator records belong in
// OTHER.

/** `table.column` → the file that encrypts it, the code that proves it, and the line of the page's encrypted list. */
export const ENCRYPTED: Record<string, { file: string; proof: RegExp; page: RegExp }> = {
  'customers.legalName': { file: 'packages/db/src/store.ts', proof: /set\.legalName = enc\(/, page: /legal name, city and state/ },
  'customers.city': { file: 'packages/db/src/store.ts', proof: /set\.city = enc\(/, page: /legal name, city and state/ },
  'customers.region': { file: 'packages/db/src/store.ts', proof: /set\.region = enc\(/, page: /legal name, city and state/ },
  'customers.phone': { file: 'packages/db/src/store.ts', proof: /set\.phone = enc\(/, page: /phone numbers/ },
  'messages.subject': { file: 'packages/db/src/store.ts', proof: /subject: cipher\.encrypt\(/, page: /subject and text of every letter/ },
  'messages.text': { file: 'packages/db/src/store.ts', proof: /text: cipher\.encrypt\(/, page: /subject and text of every letter/ },
  'messages.quote': { file: 'packages/db/src/store.ts', proof: /quote: enc\(/, page: /line the agent quoted/ },
  'households.name': { file: 'packages/db/src/households.ts', proof: /name: cipher\.encrypt\(/, page: /household.s name/ },
  'household_members.inviteEmail': { file: 'packages/db/src/households.ts', proof: /inviteEmail: cipher\.encrypt\(/, page: /address an invitation was sent to/ },
  'people_search_profiles.hints': { file: 'packages/db/src/people-search.ts', proof: /const value = encJson\(hints\)/, page: /Optional matching details/ },
  'people_search_results.notes': { file: 'packages/db/src/people-search.ts', proof: /notes: cipher\.encrypt\(r\.notes\)/, page: /scan and opt-out notes/ },
  'people_search_results.finalUrl': { file: 'packages/db/src/people-search.ts', proof: /finalUrl: enc\(r\.finalUrl\)/, page: /People-search listings/ },
  'people_search_listings.listingUrl': { file: 'packages/db/src/people-search.ts', proof: /listingUrl: cipher\.encrypt\(/, page: /its address/ },
  'people_search_listings.details': { file: 'packages/db/src/people-search.ts', proof: /const details = encJson\(l\.details\)/, page: /details read from a listing/ },
  'people_search_opt_outs.notes': { file: 'packages/db/src/people-search.ts', proof: /notes: cipher\.encrypt\(run\.result\.notes\)/, page: /scan and opt-out notes/ },
  'people_search_opt_outs.finalUrl': { file: 'packages/db/src/people-search.ts', proof: /finalUrl: enc\(run\.result\.finalUrl\)/, page: /People-search listings/ },
  'marketing_consents.ip': { file: 'packages/db/src/marketing.ts', proof: /ip: enc\(c\.ip\)/, page: /product-updates choice/ },
  'marketing_consents.userAgent': { file: 'packages/db/src/marketing.ts', proof: /userAgent: enc\(c\.userAgent\)/, page: /product-updates choice/ },
  'waitlist.email': { file: 'packages/db/src/waitlist.ts', proof: /email: cipher\.encrypt\(email\)/, page: /waitlist/ },
}

/** JSON columns that hold both: `proof` is the part the code encrypts, `page` the encrypted line, `plain` the line for the rest. */
export const MIXED: Record<string, { file: string; proof: RegExp; page: RegExp; plain: RegExp }> = {
  'customers.knownEmails': { file: 'packages/db/src/store.ts', proof: /address: cipher\.encrypt\(e\.address\)/, page: /email addresses on your profile/, plain: /when each address on your profile was confirmed/ },
  'customers.authorization': { file: 'packages/db/src/store.ts', proof: /signedName: cipher\.encrypt\(patch\.authorization\.signedName\)/, page: /name you signed your authorization with/, plain: /IP address and browser of each sign-in session, and of your signed authorization/ },
}

/** `table.column` stored readable and about a person → words of the `notEncrypted` line that tells the reader so. */
export const PLAIN_PERSONAL: Record<string, RegExp> = {
  'user.email': /sign-in email address/,
  'verification.identifier': /sign-in email address/,
  'verification.value': /sign-in email address/,
  'user.name': /name and picture link Google gives us/,
  'user.image': /name and picture link Google gives us/,
  'account.accountId': /Google.s sign-in tokens/,
  'account.accessToken': /Google.s sign-in tokens/,
  'account.refreshToken': /Google.s sign-in tokens/,
  'account.idToken': /Google.s sign-in tokens/,
  'account.scope': /Google.s sign-in tokens/,
  'session.ipAddress': /IP address and browser of each sign-in session/,
  'session.userAgent': /IP address and browser of each sign-in session/,
  'customers.mailbox': /Sepia mailbox address/,
  'messages.fromAddr': /from and to addresses of each message/,
  'messages.toAddr': /from and to addresses of each message/,
  'tasks.title': /Needs you. cards and your answers/,
  'tasks.body': /Needs you. cards and your answers/,
  'tasks.options': /Needs you. cards and your answers/,
  'tasks.answer': /Needs you. cards and your answers/,
  'events.summary': /activity log/,
  'events.data': /activity log/,
  'form_runs.notes': /notes from web-form attempts/i,
  'form_runs.finalUrl': /address the form ended on/,
  'customers.jurisdiction': /where you live as a country and a law/i,
  'customers.country': /where you live as a country and a law/i,
  'requests.jurisdiction': /where you live as a country and a law/i,
  'requests.brokerId': /which brokers were written to/,
  'requests.state': /request statuses and dates/,
  'requests.answered': /request statuses and dates/,
  'messages.classifiedAs': /what kind of answer each reply was/,
  'people_search_results.siteId': /which people-search sites were searched/i,
  'people_search_results.outcome': /which people-search sites were searched/i,
  'people_search_listings.siteId': /which of them showed a listing and its status/,
  'people_search_listings.verdict': /which of them showed a listing and its status/,
  'people_search_listings.status': /which of them showed a listing and its status/,
  'people_search_listings.needs': /which of them showed a listing and its status/,
  'people_search_opt_outs.outcome': /which of them showed a listing and its status/,
  'entitlements.plan': /your plan/,
  'entitlements.period': /your plan/,
  'entitlements.status': /your plan/,
  'entitlements.source': /your plan/,
  'entitlements.productId': /your plan/,
  'entitlements.pendingProductId': /your plan/,
  'entitlements.managementUrl': /your plan/,
  'billing_events.type': /your plan/,
  'households.plan': /your plan/,
  'household_members.role': /household roles/,
  'household_members.kind': /household roles/,
  'household_members.status': /household roles/,
  'household_members.relationship': /household roles/,
  'push_tokens.token': /notification tokens/,
  'push_tokens.platform': /notification tokens/,
  'marketing_consents.source': /product-updates choice/,
  'marketing_consents.wordingVersion': /product-updates choice/,
  'marketing_consents.wording': /product-updates choice/,
  'marketing_consents.note': /product-updates choice/,
  'marketing_suppressions.reason': /product-updates choice/,
  'marketing_sends.status': /which product emails were sent to you/,
  'marketing_sends.campaignId': /which product emails were sent to you/,
  'marketing_sends.error': /which product emails were sent to you/,
}

/** Ids, enums, storage keys, keyed hashes, secrets and operator records: nothing a reader of the page needs listed. */
export const OTHER: Record<string, string> = {
  customers: 'userId status',
  requests: 'ref userId channel',
  messages: 'id userId ref direction messageId inReplyTo spf dkim authReason rawKey',
  form_runs: 'id userId ref outcome model screenshotKey',
  tasks: 'id userId ref kind status',
  events: 'id userId ref actor kind',
  push_tokens: 'userId',
  broker_stats: 'brokerId bestModel',
  households: 'id createdBy',
  household_members: 'profileId householdId inviteTokenHash invitedBy',
  mailbox_tombstones: 'addressHash',
  deletion_log: 'id kind counts',
  people_search_profiles: 'userId mode',
  people_search_scans: 'id userId trigger mode status',
  people_search_results: 'id userId scanId screenshotKey',
  people_search_listings: 'id userId listingKey taskId screenshotKey lastScanId',
  people_search_opt_outs: 'id userId listingId kind model screenshotKey',
  entitlements: 'userId',
  marketing_consents: 'id userId',
  marketing_suppressions: 'userId',
  marketing_campaigns: 'id kind subject segment contentHash',
  marketing_sends: 'id userId messageId',
  billing_events: 'id userId',
  waitlist: 'id emailHash plan source',
  user: 'id',
  session: 'id token userId',
  account: 'id providerId userId password',
  verification: 'id',
}

/**
 * Every credential or endpoint variable the code reads → the outside company on the page that it reaches, or `ours`
 * for a secret of our own. A new provider brings a new variable, and the test fails until the page names who gets
 * what. `self` and `dev` variables never reach the hosted service.
 */
export const CREDENTIALS: Record<string, string> = {
  OPENROUTER_API_KEY: 'OpenRouter',
  POSTMARK_SERVER_TOKEN: 'Postmark',
  POSTMARK_NOTIFY_SERVER_TOKEN: 'Postmark',
  POSTMARK_WEBHOOK_SECRET: 'Postmark',
  AWS_ACCESS_KEY_ID: 'Amazon Web Services',
  AWS_SECRET_ACCESS_KEY: 'Amazon Web Services',
  BACKUP_AWS_ACCESS_KEY_ID: 'Amazon Web Services',
  BACKUP_AWS_SECRET_ACCESS_KEY: 'Amazon Web Services',
  REVENUECAT_SECRET_KEY: 'RevenueCat',
  REVENUECAT_WEBHOOK_AUTH: 'RevenueCat',
  EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'RevenueCat',
  EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'RevenueCat',
  EXPO_PUBLIC_REVENUECAT_WEB_KEY: 'RevenueCat',
  GOOGLE_CLIENT_ID: 'Google',
  GOOGLE_CLIENT_SECRET: 'Google',
  // A hosted browser from any company. The page names none, so the hosted service may not turn this on (tested).
  BROWSER_CDP_URL: 'not on the hosted service',
  BROWSER_CDP_HEADERS: 'not on the hosted service',
  SMTP_PASS: 'self',
  IMAP_PASS: 'self',
  BETTER_AUTH_SECRET: 'ours',
  ENCRYPTION_KEY: 'ours',
  BACKUP_PASSPHRASE: 'ours',
  DEV_SECRET: 'dev',
  // Not variables: a local constant that holds the RevenueCat key in the app, and a constant of the app's developer mock.
  API_KEY: 'dev',
  MOCK_INVITE_TOKEN: 'dev',
}
