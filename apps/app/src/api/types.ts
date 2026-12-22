import type { AccountDeleted, AuthorizeInput, BillingStatus, CreateHouseholdInput, Dashboard, DeleteAccountInput, DependentInput, Household, InviteInput, LetterPreview, MarketingConsent, MarketingConsentInput, Me, PeopleSearchReport, ProfileInput, PushTokenInput, RequestDetail, SearchHintsInput, Task } from '@sepia/contracts'
import type { z } from 'zod'

export type { PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
export type { AccountDeleted, ActivityItem, BillingStatus, MarketingConsent, Dashboard, Group, Household, HouseholdMember, HouseholdRole, KnownEmail, LetterPreview, Me, OnboardingStep, RequestDetail, RequestRow, Task, Totals } from '@sepia/contracts'

export type Customer = NonNullable<Me['customer']>

/** Where an export went: downloaded by the browser, or saved and handed to the share sheet on a phone. */
export interface ExportResult {
  filename: string
  via: 'download' | 'share' | 'saved'
}

/** Everything the app asks of the API. Both the HTTP client and the mock implement it. */
export interface Api {
  me(): Promise<Me>
  saveProfile(input: ProfileInput): Promise<Me>
  addEmail(address: string): Promise<Me>
  /** Whether letters to brokers list this address. The sign-in address starts out of them. */
  setEmailLetters(address: string, letters: boolean): Promise<Me>
  authorize(input: z.infer<typeof AuthorizeInput>): Promise<Me>
  /** The first letter as the server will send it, and the brokers the first day's letters go to, in order. */
  letterPreview(): Promise<LetterPreview>
  approveFirstLetters(): Promise<Me>
  dashboard(): Promise<Dashboard>
  request(ref: string): Promise<RequestDetail>
  resolveTask(id: string, answer?: string): Promise<Task>
  pauseAgent(): Promise<void>
  resumeAgent(): Promise<void>
  runAgent(): Promise<void>
  pushToken(input: z.infer<typeof PushTokenInput>): Promise<void>

  // Households (cloud/dev only). These act on the signed-in user, never on the active profile.
  household(): Promise<Household | null>
  createHousehold(input: z.infer<typeof CreateHouseholdInput>): Promise<Household>
  invite(input: z.input<typeof InviteInput>): Promise<Household>
  revokeInvite(profileId: string): Promise<Household>
  acceptInvite(token: string): Promise<Household>
  addDependent(input: z.infer<typeof DependentInput>): Promise<Household>
  /** Household, or null when you removed yourself. */
  removeMember(profileId: string): Promise<Household | null>
  leaveHousehold(): Promise<null>

  // Your data. Export acts on the active profile (yours, or a dependent you manage); deleteAccount always on your own
  // account, never the active profile.
  /** Web: downloads the archive. iOS/Android: saves it and opens the share sheet. */
  exportData(): Promise<ExportResult>
  /** The regulator complaint packet a "complaint" card offers, as a text file to read and file. */
  complaintPacket(taskId: string): Promise<ExportResult>
  deleteAccount(input: DeleteAccountInput): Promise<AccountDeleted>
  /** A guardian permanently deletes a dependent's data (DELETE /api/household/members/:id?purge=1). */
  purgeDependent(profileId: string): Promise<Household | null>

  // People-search: the audit scan report and "Is this you?" answers (the active profile).
  peopleSearch(): Promise<PeopleSearchReport>
  startScan(): Promise<PeopleSearchReport>
  confirmListing(id: string, isMe: boolean): Promise<PeopleSearchReport>
  /** The details saved so far (birth year or date, past cities, relatives, other names, phones). */
  searchHints(): Promise<SearchHintsInput>
  /** Merged on the server: omitted fields keep their value, null clears. */
  saveSearchHints(input: SearchHintsInput): Promise<void>

  // Billing: the signed-in account's plan (removal is reported for the active profile).
  billing(): Promise<BillingStatus>
  /** Re-reads the plan from RevenueCat now: after a purchase or a restore. */
  syncBilling(): Promise<BillingStatus>

  // Product updates (opt-in marketing email): always the signed-in login's own choice, never the active profile's.
  marketingConsent(): Promise<MarketingConsent>
  setMarketingConsent(input: z.infer<typeof MarketingConsentInput>): Promise<MarketingConsent>
}

/** Error codes the API returns as `{ error: code, message }`. */
export type ApiErrorCode =
  | 'unauthorized'
  | 'profile_forbidden'
  | 'forbidden'
  | 'no_household'
  | 'not_found'
  | 'invalid_invite'
  | 'not_available_in_self_mode'
  | 'already_in_household'
  | 'seats_full'
  | 'already_invited'
  | 'owner_cannot_leave'
  | 'invite_expired'
  | 'rate_limited'
  | 'invalid_input'
  | 'export_rate_limited'
  | 'owner_must_transfer_or_remove'
  | 'dependents_need_confirmation'
  | 'scan_running'
  | 'scan_rate_limited'
  | 'profile_incomplete'
  | 'billing_unavailable'

/** What we tell people for each code; the server's own message is the fallback (and wins when the copy is empty). */
const FRIENDLY: Record<ApiErrorCode, string> = {
  unauthorized: 'Your session has ended. Sign in again to continue.',
  profile_forbidden: "You can't open that profile. Only dependents you manage can be opened.",
  forbidden: 'Only the household owner or an admin can do that.',
  no_household: "You're not in a household yet.",
  not_found: "We couldn't find that. It may have been removed.",
  invalid_invite: 'This invite link is not valid. Ask the person who invited you to send a new one.',
  not_available_in_self_mode: 'Families are not available when you run Sepia yourself.',
  already_in_household: "You're already in a household. Leave it first to join another.",
  seats_full: 'Every seat on your plan is taken. Remove someone or revoke a pending invite first.',
  already_invited: 'That person already has an invite or is already a member.',
  owner_cannot_leave: "As the owner you can leave once everyone else has been removed and pending invites are revoked.",
  invite_expired: 'This invite has expired. Ask the person who invited you to send a new one.',
  rate_limited: "That's a lot of requests in a short time. Wait a minute and try again.",
  invalid_input: "Something in that wasn't quite right. Check it and try again.",
  export_rate_limited: "You've downloaded this data 3 times in the last hour. Try again a little later.",
  // The server's message explains the household situation exactly; keep it.
  owner_must_transfer_or_remove: '',
  dependents_need_confirmation: '',
  scan_running: 'A scan is already running. It takes a few minutes.',
  scan_rate_limited: 'You can start a scan once a day. Your agent also re-scans every month on its own.',
  profile_incomplete: 'Add your legal name, city and state first, so we know who to look for.',
  billing_unavailable: "We couldn't reach the billing service. Your purchase is safe; try again in a minute.",
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: ApiErrorCode | string | null = null,
    /** The whole error body, for codes that carry details (`dependents_need_confirmation` has `dependents`). */
    readonly body: Record<string, unknown> | null = null,
  ) {
    super((code && code in FRIENDLY && FRIENDLY[code as ApiErrorCode]) || message)
    this.name = 'ApiError'
  }
  get unauthorized() {
    return this.status === 401
  }
  get forbidden() {
    return this.status === 403
  }
}
