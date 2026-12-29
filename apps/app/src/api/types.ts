import type { AccountDeleted, AskAnswerInput, AskPutAwayInput, AsksView, AuthorizationView, ComplaintPacket, AuthorizeInput, BillingStatus, ChangeNameInput, CreateHouseholdInput, Dashboard, DeleteAccountInput, DependentInput, EditProfileInput, ProgressReport, ProgressView, FirstLetters, Household, InfoTrail, InformationView, InviteInput, LetterPreview, MarketingConsent, MarketingConsentInput, Me, MessageDetail, MessageRow, NewsPage, NotificationsInput, PageStory, PeopleSearchReport, ProfileInput, PushTokenInput, ReportsView, RequestDetail, RequestReport, SearchHintsInput, SearchReport, SessionRow, SharedView, Task, UpdateDetail } from '@sepia/contracts'
import type { z } from 'zod'

export type { PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
export type { AccountDeleted, ActivityItem, AuthorizationView, BillingStatus, FirstLetters, MarketingConsent, Dashboard, Group, Household, HouseholdMember, HouseholdRole, KnownEmail, LetterPreview, Me, MessageDetail, MessageRow, OnboardingStep, ProgressReport, ProgressView, ProofItem, RequestDetail, RequestRow, SessionRow, SharedView, Task, Totals, UpdateRow } from '@sepia/contracts'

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
  /** From the request page: record one of `RequestDetail.answers` (a broker's answer, a complaint you filed). */
  requestAnswer(ref: string, answer: string): Promise<RequestDetail>
  pauseAgent(): Promise<void>
  resumeAgent(): Promise<void>
  runAgent(): Promise<void>
  pushToken(input: z.infer<typeof PushTokenInput>): Promise<void>
  /** On sign-out: this phone stops getting alerts for the account. */
  removePushToken(token: string): Promise<void>

  // Your details after setup (the active profile, except notifications and sessions: the login's own).
  /** Where you live. After a move, letters not sent yet go under the new place's law. */
  editProfile(input: EditProfileInput): Promise<Me>
  /** A new legal name. With an authorization in force it needs a signature on the text for the new name. */
  changeName(input: ChangeNameInput): Promise<Me>
  removeEmail(address: string): Promise<Me>
  resendEmail(address: string): Promise<Me>
  /** The authorization: the text to sign now, the one in force (exactly as signed) and its history. */
  authorization(): Promise<AuthorizationView>
  /** The text for a name that is not saved yet (a name change is signed before it is saved). */
  previewAuthorization(legalName: string): Promise<AuthorizationView>
  /** Stops all new work in the person's name until a new one is signed. */
  revokeAuthorization(): Promise<Me>
  /** The first letters in the order they really go out, and what each lists. */
  firstLetters(): Promise<FirstLetters>
  /** The profile's Sepia mailbox, newest first. */
  messages(): Promise<MessageRow[]>
  message(id: string): Promise<MessageDetail>
  /** One card with the message it is about, a page to open and what each answer does. */
  /** `profile`: look in this one (null: one's own) instead of the open one. */
  task(id: string, profile?: string | null): Promise<Task>
  /** Only what is given is changed. */
  setNotifications(input: NotificationsInput): Promise<Me>

  // What was done, what came of it, and what the person was told about it.
  progress(): Promise<ProgressView>
  /** "Since you were last here" starts again from now. */
  progressSeen(): Promise<void>
  /** One message, as it was written. The login's own, whatever profile is open. */
  update(id: string): Promise<UpdateDetail>
  report(kind: ProgressReport['kind']): Promise<ProgressReport>

  // What's new, what would help, the reports and your information (contracts SIGNED_IN_ROUTES).
  /** `before`: the `before` of the page above. */
  news(before?: number): Promise<NewsPage>
  /** Read up to the newest item that was on screen. */
  newsSeen(upTo: number): Promise<void>
  asks(): Promise<AsksView>
  /** For exactly the pages on screen. 409 `ask_changed`: they are not the same any more. */
  answerAsk(input: AskAnswerInput): Promise<AsksView>
  putAwayAsk(input: AskPutAwayInput): Promise<AsksView>
  /** Undo of putting away. */
  recallAsk(key: string): Promise<AsksView>
  reports(): Promise<ReportsView>
  search(id: string): Promise<SearchReport>
  requestReport(ref: string): Promise<RequestReport>
  /** The page of a site, from the day it was found. */
  pageStory(listingId: string): Promise<PageStory>
  /** A report as one file to keep: `file` of a SearchReport, RequestReport or PageStory. */
  reportFile(kind: 'search' | 'request' | 'page', id: string): Promise<ExportResult>
  information(): Promise<InformationView>
  /** Who has had one item so far. */
  informationTrail(id: string): Promise<InfoTrail>
  removeInformation(id: string): Promise<InformationView>
  sessions(): Promise<SessionRow[]>
  signOutEverywhere(): Promise<{ ok: true; ended: number }>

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
  /** The same packet by its own id, from the request page (the card on Home may be hidden). */
  complaintDocument(packetId: string): Promise<ExportResult>
  /** The person says they filed the packet: every request in it closes as "complaint filed". */
  complaintFiled(packetId: string): Promise<ComplaintPacket>
  deleteAccount(input: DeleteAccountInput): Promise<AccountDeleted>
  /** A guardian permanently deletes a dependent's data (DELETE /api/household/members/:id?purge=1). */
  purgeDependent(profileId: string): Promise<Household | null>
  /** A dependent removed earlier comes back to the household (their agent stays paused). */
  restoreDependent(profileId: string): Promise<Household>
  /** Mail an adult you manage the private link to what is done in their name. */
  shareView(profileId: string, email: string): Promise<{ ok: true }>
  /** No sign-in: the token from that link is the key. */
  sharedView(token: string): Promise<SharedView>
  sharedStop(token: string): Promise<SharedView>
  sharedStart(token: string): Promise<SharedView>

  // People-search: the audit scan report and "Is this you?" answers (the active profile).
  peopleSearch(): Promise<PeopleSearchReport>
  startScan(): Promise<PeopleSearchReport>
  confirmListing(id: string, isMe: boolean): Promise<PeopleSearchReport>
  /** The address of a listing the person found on their own device, for the card with `handover.paste`. 400 says why it cannot be one. */
  pasteListing(taskId: string, url: string): Promise<Task>
  /** The details saved so far (birth year or date, past cities, relatives, other names, phones). */
  searchHints(): Promise<SearchHintsInput>
  /** Merged on the server: omitted fields keep their value, null clears. */
  /** `ruledOut`: unanswered listings the new details ruled out, no longer in the report. */
  saveSearchHints(input: SearchHintsInput): Promise<{ ruledOut: number }>

  // Billing: the signed-in account's plan (removal is reported for the active profile).
  billing(): Promise<BillingStatus>
  /** Re-reads the plan from RevenueCat now: after a purchase or a restore. */
  syncBilling(): Promise<BillingStatus>
  /** Uses an access code: a plan, free, for a set time. Always for the signed-in account. */
  redeemCode(code: string): Promise<BillingStatus>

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
  | 'name_locked'
  | 'name_change_limit'
  | 'authorization_changed'
  | 'authorization_required'
  | 'email_rate_limited'
  | 'too_many_emails'
  | 'subscription_active'
  | 'removed_dependents_remain'
  | 'not_removed'
  | 'not_a_managed_adult'
  | 'invalid_link'
  | 'invalid_code'
  | 'code_already_used'
  | 'code_not_needed'
  | 'plan_already_on'
  | 'letters_held'
  /** Ours, not the API's: no answer within the limit (lib/timeout.ts). */
  | 'too_slow'

/** What we tell people for each code; the server's own message is the fallback (and wins when the copy is empty). */
const FRIENDLY: Record<ApiErrorCode, string> = {
  unauthorized: 'Your session has ended. Sign in again to continue.',
  profile_forbidden: "You can't open that profile. Only dependents you manage can be opened.",
  forbidden: 'Only the household owner or an admin can do that.',
  no_household: "You're not in a household yet.",
  not_found: "We couldn't find that. It may have been removed.",
  invalid_invite: 'This invite link is not valid. Ask the person who invited you to send a new one.',
  not_available_in_self_mode: 'Adding people is not available when you run Sepia yourself.',
  already_in_household: "You're already in a household. Leave it first to join another.",
  // The server's words fit both who adds somebody and who takes up an invitation.
  seats_full: '',
  already_invited: 'That person already has an invite or is already a member.',
  owner_cannot_leave: "As the owner you can leave once everyone else has been removed and pending invites are revoked.",
  invite_expired: 'This invite has expired. Ask the person who invited you to send a new one.',
  // Some of these limits last a minute and some a day or a month: the server's message says which.
  rate_limited: '',
  invalid_input: "Something in that wasn't quite right. Check it and try again.",
  export_rate_limited: "You've downloaded this data 3 times in the last hour. Try again a little later.",
  // The server's message explains the household situation exactly; keep it.
  owner_must_transfer_or_remove: '',
  dependents_need_confirmation: '',
  scan_running: 'A scan is already running. It takes a few minutes.',
  scan_rate_limited: 'You can start a scan once a day.',
  profile_incomplete: 'Add your legal name, city and state first, so we know who to look for.',
  billing_unavailable: "We couldn't reach the billing service. Your purchase is safe; try again in a minute.",
  name_locked: 'Your legal name is locked once the authorization is signed. Change it in Settings: it needs a new signature.',
  // The server's message says who to write to.
  name_change_limit: '',
  authorization_changed: 'The authorization text has changed since it was shown. Read it again, then sign.',
  authorization_required: 'The authorization was withdrawn, so nothing is sent or searched. Sign a new one in Settings to start again.',
  email_rate_limited: '',
  too_many_emails: 'You can list up to 10 addresses. Remove one first.',
  subscription_active: '',
  removed_dependents_remain: 'You removed someone whose data is still held. Delete it or restore them first.',
  not_removed: 'That person is not waiting to be restored or deleted.',
  not_a_managed_adult: 'A private link is for an adult you manage.',
  invalid_link: 'This link is not valid any more. Ask the person who sent it for a new one.',
  // The server's words are the ones to show: they say what to do with the code, and never why it failed.
  invalid_code: '',
  code_already_used: '',
  code_not_needed: '',
  plan_already_on: '',
  letters_held: '',
  too_slow: '',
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
